import { describe, expect, it } from 'vitest';
import {
	WebhookError,
	parseFlutterwaveEvent,
	parsePaystackEvent,
	verifyFlutterwaveSignature,
	verifyPaystackSignature,
} from '../src/index.js';
import {
	FLW_HASH,
	PAYSTACK_SECRET,
	flutterwavePayload,
	paystackPayload,
	signPaystack,
} from './helpers.js';

describe('verifyPaystackSignature', () => {
	it('matches a vector computed independently with openssl', () => {
		// printf '%s' '{"event":"charge.success","data":{"id":1}}' | openssl dgst -sha512 -hmac 'sk_test_vector' -hex
		const body = '{"event":"charge.success","data":{"id":1}}';
		const signature =
			'd08a16771c905a5f998b542bd6c9565d9cd599766d76b8d1ecdef399a5addb641a644a0e44920f6b78508d7e5fc32a6c703a942fdefa5c8035e142a3c98fa2f0';
		expect(verifyPaystackSignature(body, signature, 'sk_test_vector')).toBe(true);
		expect(verifyPaystackSignature(body, signature, 'sk_test_other')).toBe(false);
	});

	it('accepts bytes and upper-case hex', () => {
		const body = paystackPayload();
		const sig = signPaystack(body).toUpperCase();
		expect(verifyPaystackSignature(new TextEncoder().encode(body), sig, PAYSTACK_SECRET)).toBe(
			true,
		);
	});

	it('rejects a body changed by one byte, a missing header and an empty secret', () => {
		const body = paystackPayload();
		const sig = signPaystack(body);
		expect(verifyPaystackSignature(body.replace('150000', '150001'), sig, PAYSTACK_SECRET)).toBe(
			false,
		);
		expect(verifyPaystackSignature(body, null, PAYSTACK_SECRET)).toBe(false);
		expect(verifyPaystackSignature(body, sig, '')).toBe(false);
	});

	it('rejects re-serialised JSON, which is why the raw body matters', () => {
		const body = paystackPayload();
		const sig = signPaystack(body);
		const reserialised = JSON.stringify(JSON.parse(body), null, 2);
		expect(verifyPaystackSignature(reserialised, sig, PAYSTACK_SECRET)).toBe(false);
	});
});

describe('verifyFlutterwaveSignature', () => {
	it('accepts the exact secret hash and nothing else', () => {
		expect(verifyFlutterwaveSignature(FLW_HASH, FLW_HASH)).toBe(true);
		expect(verifyFlutterwaveSignature(` ${FLW_HASH} `, FLW_HASH)).toBe(true);
		expect(verifyFlutterwaveSignature(`${FLW_HASH}x`, FLW_HASH)).toBe(false);
		expect(verifyFlutterwaveSignature(FLW_HASH.slice(0, -1), FLW_HASH)).toBe(false);
		expect(verifyFlutterwaveSignature(undefined, FLW_HASH)).toBe(false);
		expect(verifyFlutterwaveSignature(FLW_HASH, '')).toBe(false);
	});
});

describe('parsePaystackEvent', () => {
	it('normalizes a charge.success event', () => {
		const event = parsePaystackEvent(paystackPayload({ currency: 'ngn' }));
		expect(event).toMatchObject({
			provider: 'paystack',
			type: 'charge.success',
			key: 'paystack:charge.success:4099260516',
			id: '4099260516',
			reference: 'ref_abc123',
			amountMinor: 150000,
			currency: 'NGN',
		});
		expect(event.occurredAt?.toISOString()).toBe('2026-12-01T10:00:05.000Z');
	});

	it('falls back to created_at and tolerates missing amount', () => {
		const event = parsePaystackEvent(paystackPayload({ paid_at: null, amount: undefined }));
		expect(event.occurredAt?.toISOString()).toBe('2026-12-01T10:00:00.000Z');
		expect(event.amountMinor).toBeNull();
	});

	it.each([
		['not json', 'Body is not valid JSON'],
		['[]', 'Body is not a JSON object'],
		['{"data":{"id":1}}', 'Missing "event"'],
		['{"event":"x"}', 'Missing "data" object'],
		['{"event":"x","data":{}}', 'Missing "data.id"'],
		['{"event":"x","data":{"id":1,"amount":"100"}}', 'minor units'],
		['{"event":"x","data":{"id":1,"amount":1.5}}', 'minor units'],
	])('rejects %s', (body, message) => {
		expect(() => parsePaystackEvent(body)).toThrow(WebhookError);
		expect(() => parsePaystackEvent(body)).toThrow(message);
	});
});

describe('parseFlutterwaveEvent', () => {
	it('converts the major-unit amount to minor units', () => {
		const event = parseFlutterwaveEvent(flutterwavePayload());
		expect(event).toMatchObject({
			provider: 'flutterwave',
			key: 'flutterwave:charge.completed:285959875',
			reference: 'tx_789',
			amountMinor: 150050,
			currency: 'NGN',
		});
	});

	it('handles zero-decimal currencies and string amounts', () => {
		expect(
			parseFlutterwaveEvent(flutterwavePayload({ amount: '25000', currency: 'XOF' })).amountMinor,
		).toBe(25000);
	});

	it('rejects an amount without a currency or a non-numeric amount', () => {
		expect(() => parseFlutterwaveEvent(flutterwavePayload({ currency: undefined }))).toThrow(
			'needs a numeric value',
		);
		expect(() => parseFlutterwaveEvent(flutterwavePayload({ amount: 'abc' }))).toThrow(
			'is not a number',
		);
	});
});
