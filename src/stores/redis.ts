import { newToken } from '../crypto.js';
import type { IdempotencyStore, RunResult } from '../types.js';

/**
 * The three Redis calls the store needs, in ioredis's call shape. With node-redis, wrap it:
 * `{ set: (k, v, _px, ms, _nx) => client.set(k, v, { PX: ms, NX: true }), get: (k) => client.get(k),
 *    eval: (s, n, ...a) => client.eval(s, { keys: a.slice(0, n).map(String), arguments: a.slice(n).map(String) }) }`
 */
export interface RedisLike {
	set(key: string, value: string, px: 'PX', ms: number, nx: 'NX'): Promise<'OK' | null | string>;
	get(key: string): Promise<string | null>;
	eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

export interface RedisStoreOptions {
	/** Key prefix. Default `webhook-once:`. */
	prefix?: string;
	/** How long a completed key is remembered. Default 7 days; keep it longer than the provider's retry window. */
	doneTtlMs?: number;
}

// Compare-and-set: only the worker still holding the lease may mark the key done or release it.
// Without the token check, a worker whose lease expired could overwrite a newer worker's claim.
const COMPLETE = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('SET', KEYS[1], 'done', 'PX', ARGV[2]) else return nil end`;
const RELEASE = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end`;

export function redisStore(client: RedisLike, options: RedisStoreOptions = {}): IdempotencyStore {
	const prefix = options.prefix ?? 'webhook-once:';
	const doneTtlMs = options.doneTtlMs ?? 7 * 24 * 60 * 60 * 1000;

	return {
		async run<T>(
			key: string,
			fn: (ctx: undefined) => Promise<T>,
			{ leaseMs }: { leaseMs: number },
		): Promise<RunResult<T>> {
			const redisKey = prefix + key;
			const claim = `processing:${newToken()}`;
			const ok = await client.set(redisKey, claim, 'PX', leaseMs, 'NX');
			if (ok === null) {
				const existing = await client.get(redisKey);
				// A null here means the other claim expired between SET and GET: report in_flight and
				// let the provider retry rather than racing for it.
				return existing === 'done' ? { status: 'duplicate' } : { status: 'in_flight' };
			}
			let value: T;
			try {
				value = await fn(undefined);
			} catch (error) {
				await client.eval(RELEASE, 1, redisKey, claim);
				throw error;
			}
			await client.eval(COMPLETE, 1, redisKey, claim, doneTtlMs);
			return { status: 'processed', value };
		},
	};
}
