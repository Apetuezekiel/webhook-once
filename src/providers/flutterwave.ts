import { safeEqual, toBytes } from '../crypto.js';
import { WebhookError } from '../errors.js';
import { toMinorUnits } from '../money.js';
import type { WebhookEvent } from '../types.js';
import { dateOrNull, parseBody, stringOrNull } from './shared.js';

export const FLUTTERWAVE_SIGNATURE_HEADER = 'verif-hash';

/**
 * Flutterwave sends the "secret hash" you set in the dashboard, verbatim, in `verif-hash`.
 * It is a shared secret, not a signature over the body, so it proves the sender but not that
 * the body is unchanged: re-query the transaction before giving value, as Flutterwave advises.
 */
export function verifyFlutterwaveSignature(
	headerValue: string | null | undefined,
	secretHash: string,
): boolean {
	if (!headerValue || !secretHash) return false;
	return safeEqual(secretHash, headerValue.trim());
}

/** Parses an already-verified Flutterwave body. Flutterwave amounts are major units. */
export function parseFlutterwaveEvent(rawBody: string | Uint8Array): WebhookEvent {
	const { payload, type, data, id } = parseBody(toBytes(rawBody));
	const currency = stringOrNull(data.currency)?.toUpperCase() ?? null;
	let amountMinor: number | null = null;
	if (data.amount !== undefined) {
		if (!currency || (typeof data.amount !== 'number' && typeof data.amount !== 'string')) {
			throw new WebhookError(
				'malformed',
				'Flutterwave "data.amount" needs a numeric value and a currency',
			);
		}
		amountMinor = toMinorUnits(data.amount, currency);
		if (amountMinor === null)
			throw new WebhookError('malformed', 'Flutterwave "data.amount" is not a number');
	}
	return {
		provider: 'flutterwave',
		type,
		key: `flutterwave:${type}:${id}`,
		id,
		reference: stringOrNull(data.tx_ref),
		amountMinor,
		currency,
		occurredAt: dateOrNull(data.created_at),
		data,
		payload,
	};
}
