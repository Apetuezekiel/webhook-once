import { createHmac } from 'node:crypto';

export const PAYSTACK_SECRET = 'sk_test_webhook_once';
export const FLW_HASH = 'flw-secret-hash-for-tests';

export function paystackPayload(data: Record<string, unknown> = {}, event = 'charge.success') {
	return JSON.stringify({
		event,
		data: {
			id: 4099260516,
			reference: 'ref_abc123',
			amount: 150000,
			currency: 'NGN',
			status: 'success',
			paid_at: '2026-12-01T10:00:05.000Z',
			created_at: '2026-12-01T10:00:00.000Z',
			...data,
		},
	});
}

export function signPaystack(body: string, secret = PAYSTACK_SECRET): string {
	return createHmac('sha512', secret).update(body).digest('hex');
}

export function paystackRequest(data: Record<string, unknown> = {}, event = 'charge.success') {
	const body = paystackPayload(data, event);
	return { body, headers: { 'x-paystack-signature': signPaystack(body) } };
}

export function flutterwavePayload(data: Record<string, unknown> = {}, event = 'charge.completed') {
	return JSON.stringify({
		event,
		data: {
			id: 285959875,
			tx_ref: 'tx_789',
			flw_ref: 'FLW-MOCK-1',
			amount: 1500.5,
			currency: 'NGN',
			status: 'successful',
			created_at: '2026-12-01T10:00:00.000Z',
			...data,
		},
	});
}

export function flutterwaveRequest(data: Record<string, unknown> = {}, event = 'charge.completed') {
	return { body: flutterwavePayload(data, event), headers: { 'verif-hash': FLW_HASH } };
}

export function deferred<T = void>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}
