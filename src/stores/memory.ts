import { newToken } from '../crypto.js';
import type { IdempotencyStore, RunResult } from '../types.js';

type Entry =
	| { status: 'processing'; token: string; until: number }
	| { status: 'done'; until: number };

export interface MemoryStoreOptions {
	/** How long a completed key is remembered. Default 7 days. */
	doneTtlMs?: number;
	now?: () => number;
}

/**
 * Single-process store for tests and local development. Safe against concurrent deliveries
 * inside one Node process only; use the Redis or Postgres store once you run more than one.
 */
export function memoryStore(
	options: MemoryStoreOptions = {},
): IdempotencyStore & { size(): number } {
	const doneTtlMs = options.doneTtlMs ?? 7 * 24 * 60 * 60 * 1000;
	const now = options.now ?? Date.now;
	const entries = new Map<string, Entry>();

	return {
		size: () => entries.size,
		async run<T>(
			key: string,
			fn: (ctx: undefined) => Promise<T>,
			{ leaseMs }: { leaseMs: number },
		): Promise<RunResult<T>> {
			const current = entries.get(key);
			const t = now();
			if (current && current.until > t) {
				return current.status === 'done' ? { status: 'duplicate' } : { status: 'in_flight' };
			}
			const token = newToken();
			entries.set(key, { status: 'processing', token, until: t + leaseMs });
			const owns = () => {
				const e = entries.get(key);
				return e?.status === 'processing' && e.token === token;
			};
			let value: T;
			try {
				value = await fn(undefined);
			} catch (error) {
				if (owns()) entries.delete(key);
				throw error;
			}
			if (owns()) entries.set(key, { status: 'done', until: now() + doneTtlMs });
			return { status: 'processed', value };
		},
	};
}
