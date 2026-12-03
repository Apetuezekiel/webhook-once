import { Redis } from 'ioredis';
import { afterAll, describe, expect, it } from 'vitest';
import { redisStore } from '../../src/index.js';
import { storeContract } from '../store-contract.js';

const url = process.env.REDIS_URL;
const client = url ? new Redis(url, { lazyConnect: false, maxRetriesPerRequest: 1 }) : null;

// Skipped without REDIS_URL. CI always sets it, so a skip there would show up as a failure to cover.
describe.skipIf(!client)('redisStore against a real Redis', () => {
	afterAll(async () => {
		await client?.quit();
	});

	storeContract(() => redisStore(client as Redis, { prefix: `test:${Date.now()}:` }));

	it('stores done with the configured TTL', async () => {
		const prefix = `ttl:${Date.now()}:`;
		const store = redisStore(client as Redis, { prefix, doneTtlMs: 5000 });
		await store.run('k', async () => undefined, { leaseMs: 1000 });
		expect(await client?.get(`${prefix}k`)).toBe('done');
		const ttl = (await client?.pttl(`${prefix}k`)) ?? 0;
		expect(ttl).toBeGreaterThan(4000);
		expect(ttl).toBeLessThanOrEqual(5000);
	});
});
