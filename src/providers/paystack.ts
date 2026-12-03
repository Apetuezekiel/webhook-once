import { hmacHex, safeEqual, toBytes } from '../crypto.js';
import { WebhookError } from '../errors.js';
import type { WebhookEvent } from '../types.js';
import { dateOrNull, parseBody, stringOrNull } from './shared.js';

export const PAYSTACK_SIGNATURE_HEADER = 'x-paystack-signature';

/**
 * Paystack signs the exact request bytes with HMAC SHA512, keyed by your secret key,
 * hex encoded in `x-paystack-signature`. Verify against the raw body, before any JSON parsing:
 * re-serialising parsed JSON changes the bytes and breaks the signature.
 */
export function verifyPaystackSignature(
	rawBody: string | Uint8Array,
	signature: string | null | undefined,
	secretKey: string,
): boolean {
	if (!signature || !secretKey) return false;
	const expected = hmacHex('sha512', secretKey, toBytes(rawBody));
	return safeEqual(expected, signature.trim().toLowerCase());
}

/** Parses an already-verified Paystack body. Paystack amounts are already in minor units. */
export function parsePaystackEvent(rawBody: string | Uint8Array): WebhookEvent {
	const { payload, type, data, id } = parseBody(toBytes(rawBody));
	const amount = data.amount;
	if (amount !== undefined && (typeof amount !== 'number' || !Number.isSafeInteger(amount))) {
		throw new WebhookError('malformed', 'Paystack "data.amount" must be an integer in minor units');
	}
	const currency = stringOrNull(data.currency);
	return {
		provider: 'paystack',
		type,
		key: `paystack:${type}:${id}`,
		id,
		reference: stringOrNull(data.reference),
		amountMinor: typeof amount === 'number' ? amount : null,
		currency: currency ? currency.toUpperCase() : null,
		occurredAt: dateOrNull(data.paid_at, data.paidAt, data.created_at, data.createdAt),
		data,
		payload,
	};
}
