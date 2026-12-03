import { describe, expect, it, vi } from 'vitest';
import { handleWebhook, memoryStore } from '../src/index.js';
import {
	FLW_HASH,
	PAYSTACK_SECRET,
	flutterwaveRequest,
	paystackRequest,
	signPaystack,
} from './helpers.js';
import { storeContract } from './store-contract.js';

describe('memoryStore contract', () => {
	storeContract(() => memoryStore());
});

describe('memoryStore', () => {
	it('forgets a done key after doneTtlMs', async () => {
		let t = 0;
		const store = memoryStore({ doneTtlMs: 1000, now: () => t });
		const run = () => store.run('k', async () => 'v', { leaseMs: 100 });
		expect(await run()).toEqual({ status: 'processed', value: 'v' });
		expect(await run()).toEqual({ status: 'duplicate' });
		t = 2000;
		expect((await run()).status).toBe('processed');
		expect(store.size()).toBe(1);
	});
});

describe('handleWebhook', () => {
	const base = { provider: 'paystack' as const, secret: PAYSTACK_SECRET };

	it('passes the normalized event to onEvent', async () => {
		const onEvent = vi.fn();
		const { body, headers } = paystackRequest();
		const result = await handleWebhook(body, headers, { ...base, store: memoryStore(), onEvent });
		expect(result).toMatchObject({ outcome: 'processed', status: 200 });
		expect(onEvent).toHaveBeenCalledOnce();
		expect(onEvent.mock.calls[0]?.[0]).toMatchObject({
			key: 'paystack:charge.success:4099260516',
			amountMinor: 150000,
		});
	});

	it('returns 401 and never runs the handler on a bad signature', async () => {
		const onEvent = vi.fn();
		const { body } = paystackRequest();
		const result = await handleWebhook(
			body,
			{ 'x-paystack-signature': signPaystack(body, 'wrong') },
			{
				...base,
				store: memoryStore(),
				onEvent,
			},
		);
		expect(result).toMatchObject({ outcome: 'invalid_signature', status: 401 });
		expect(onEvent).not.toHaveBeenCalled();
	});

	it('returns 400 for a signed but malformed body', async () => {
		const body = '{"event":"charge.success"}';
		const result = await handleWebhook(
			body,
			{ 'x-paystack-signature': signPaystack(body) },
			{
				...base,
				store: memoryStore(),
				onEvent: () => {},
			},
		);
		expect(result).toMatchObject({ outcome: 'malformed', status: 400 });
	});

	it('reads headers from a Headers instance and from array values', async () => {
		const { body, headers } = paystackRequest();
		const store = memoryStore();
		const fromHeaders = await handleWebhook(body, new Headers(headers), {
			...base,
			store,
			onEvent: () => {},
		});
		expect(fromHeaders.outcome).toBe('processed');
		const fromArray = await handleWebhook(
			body,
			{ 'X-Paystack-Signature': [headers['x-paystack-signature']] },
			{
				...base,
				store,
				onEvent: () => {},
			},
		);
		expect(fromArray.outcome).toBe('duplicate');
	});

	it('rejects stale and future-dated events only when the checks are switched on', async () => {
		const now = () => Date.parse('2026-12-03T00:00:00.000Z');
		const { body, headers } = paystackRequest();
		const store = memoryStore();
		const stale = await handleWebhook(body, headers, {
			...base,
			store,
			now,
			maxAgeMs: 60_000,
			onEvent: () => {},
		});
		expect(stale).toMatchObject({ outcome: 'stale', status: 400 });
		const future = await handleWebhook(body, headers, {
			...base,
			store,
			now: () => Date.parse('2026-11-01T00:00:00.000Z'),
			maxFutureSkewMs: 60_000,
			onEvent: () => {},
		});
		expect(future).toMatchObject({ outcome: 'stale', status: 400 });
		const off = await handleWebhook(body, headers, { ...base, store, now, onEvent: () => {} });
		expect(off.outcome).toBe('processed');
	});

	it('reports handler errors through onError and returns 500', async () => {
		const onError = vi.fn();
		const { body, headers } = paystackRequest();
		const boom = new Error('boom');
		const result = await handleWebhook(body, headers, {
			...base,
			store: memoryStore(),
			onError,
			onEvent: () => {
				throw boom;
			},
		});
		expect(result).toMatchObject({ outcome: 'error', status: 500, error: boom });
		expect(onError).toHaveBeenCalledWith(boom, expect.objectContaining({ provider: 'paystack' }));
	});

	it('handles Flutterwave end to end', async () => {
		const { body, headers } = flutterwaveRequest();
		const store = memoryStore();
		const options = {
			provider: 'flutterwave' as const,
			secret: FLW_HASH,
			store,
			onEvent: () => {},
		};
		expect((await handleWebhook(body, headers, options)).outcome).toBe('processed');
		expect((await handleWebhook(body, headers, options)).outcome).toBe('duplicate');
		expect((await handleWebhook(body, { 'verif-hash': 'nope' }, options)).outcome).toBe(
			'invalid_signature',
		);
	});
});
