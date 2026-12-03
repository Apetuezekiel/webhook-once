import { expect, it } from 'vitest';
import { type IdempotencyStore, handleWebhook } from '../src/index.js';
import { PAYSTACK_SECRET, deferred, paystackRequest } from './helpers.js';

let counter = 0;
/** A fresh event id per test, so suites sharing one Redis or database never collide. */
export function freshId(): number {
	counter += 1;
	return Date.now() * 1000 + counter;
}

/** Behaviour every lease-based store must have. `makeStore` is called once per test. */
export function storeContract(makeStore: () => IdempotencyStore) {
	it('runs the handler once for 50 parallel deliveries of the same event', async () => {
		const store = makeStore();
		const { body, headers } = paystackRequest({ id: freshId() });
		let runs = 0;
		const results = await Promise.all(
			Array.from({ length: 50 }, () =>
				handleWebhook(body, headers, {
					provider: 'paystack',
					secret: PAYSTACK_SECRET,
					store,
					onEvent: async () => {
						runs += 1;
						await new Promise((r) => setTimeout(r, 20));
					},
				}),
			),
		);
		expect(runs).toBe(1);
		const outcomes = results.map((r) => r.outcome);
		expect(outcomes.filter((o) => o === 'processed')).toHaveLength(1);
		expect(outcomes.every((o) => ['processed', 'duplicate', 'in_flight'].includes(o))).toBe(true);
	});

	it('answers duplicate for a redelivery after success', async () => {
		const store = makeStore();
		const { body, headers } = paystackRequest({ id: freshId() });
		const options = {
			provider: 'paystack' as const,
			secret: PAYSTACK_SECRET,
			store,
			onEvent: () => {},
		};
		expect((await handleWebhook(body, headers, options)).outcome).toBe('processed');
		const again = await handleWebhook(body, headers, options);
		expect(again).toMatchObject({ outcome: 'duplicate', status: 200 });
	});

	it('answers in_flight (409) while another delivery holds the lease', async () => {
		const store = makeStore();
		const { body, headers } = paystackRequest({ id: freshId() });
		const gate = deferred();
		const entered = deferred();
		const first = handleWebhook(body, headers, {
			provider: 'paystack',
			secret: PAYSTACK_SECRET,
			store,
			onEvent: async () => {
				entered.resolve();
				await gate.promise;
			},
		});
		await entered.promise;
		const second = await handleWebhook(body, headers, {
			provider: 'paystack',
			secret: PAYSTACK_SECRET,
			store,
			onEvent: () => {
				throw new Error('must not run');
			},
		});
		expect(second).toMatchObject({ outcome: 'in_flight', status: 409 });
		gate.resolve();
		expect((await first).outcome).toBe('processed');
	});

	it('releases the claim when the handler throws, so the retry runs it', async () => {
		const store = makeStore();
		const { body, headers } = paystackRequest({ id: freshId() });
		let attempts = 0;
		const options = {
			provider: 'paystack' as const,
			secret: PAYSTACK_SECRET,
			store,
			onEvent: () => {
				attempts += 1;
				if (attempts === 1) throw new Error('database down');
			},
		};
		expect(await handleWebhook(body, headers, options)).toMatchObject({
			outcome: 'error',
			status: 500,
		});
		expect((await handleWebhook(body, headers, options)).outcome).toBe('processed');
		expect((await handleWebhook(body, headers, options)).outcome).toBe('duplicate');
		expect(attempts).toBe(2);
	});

	it('lets a later delivery take over an expired lease, and the stale holder cannot overwrite it', async () => {
		const store = makeStore();
		const { body, headers } = paystackRequest({ id: freshId() });
		const slowGate = deferred();
		const slowEntered = deferred();
		const slow = handleWebhook(body, headers, {
			provider: 'paystack',
			secret: PAYSTACK_SECRET,
			store,
			leaseMs: 50,
			onEvent: async () => {
				slowEntered.resolve();
				await slowGate.promise;
				throw new Error('slow worker fails after losing its lease');
			},
		});
		await slowEntered.promise;
		await new Promise((r) => setTimeout(r, 120));
		const takeover = await handleWebhook(body, headers, {
			provider: 'paystack',
			secret: PAYSTACK_SECRET,
			store,
			onEvent: () => {},
		});
		expect(takeover.outcome).toBe('processed');
		slowGate.resolve();
		expect((await slow).outcome).toBe('error');
		// The slow worker's release must not have deleted the new owner's 'done' record.
		const after = await handleWebhook(body, headers, {
			provider: 'paystack',
			secret: PAYSTACK_SECRET,
			store,
			onEvent: () => {
				throw new Error('must not run');
			},
		});
		expect(after.outcome).toBe('duplicate');
	});
}
