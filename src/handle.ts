import { toBytes } from './crypto.js';
import { WebhookError } from './errors.js';
import { getHeader } from './headers.js';
import {
	FLUTTERWAVE_SIGNATURE_HEADER,
	parseFlutterwaveEvent,
	verifyFlutterwaveSignature,
} from './providers/flutterwave.js';
import {
	PAYSTACK_SIGNATURE_HEADER,
	parsePaystackEvent,
	verifyPaystackSignature,
} from './providers/paystack.js';
import type { HeadersInput, IdempotencyStore, Provider, WebhookEvent } from './types.js';

export interface HandleOptions<Ctx = undefined> {
	provider: Provider;
	/** Paystack: your secret key. Flutterwave: the secret hash set in the dashboard. */
	secret: string;
	store: IdempotencyStore<Ctx>;
	/** Your business logic. Runs at most once per event key. Throw to have the provider retry. */
	onEvent: (event: WebhookEvent, ctx: Ctx) => Promise<void> | void;
	/**
	 * How long one delivery may hold an event before another delivery may take it over.
	 * Set it above your handler's worst-case run time. Default 60 seconds.
	 */
	leaseMs?: number;
	/**
	 * Reject events whose provider timestamp is older than this. Off by default, because
	 * providers retry for hours or days and a legitimate retry is still an old event. When on,
	 * keep it longer than the provider's retry window. Events with no timestamp pass.
	 */
	maxAgeMs?: number;
	/** Reject events timestamped further in the future than this. Off by default. */
	maxFutureSkewMs?: number;
	/** Called with errors thrown by `onEvent` or the store, before the 500 is returned. */
	onError?: (error: unknown, event: WebhookEvent) => void;
	now?: () => number;
}

export type HandleResult =
	| { outcome: 'processed'; status: 200; event: WebhookEvent }
	| { outcome: 'duplicate'; status: 200; event: WebhookEvent }
	| { outcome: 'in_flight'; status: 409; event: WebhookEvent }
	| { outcome: 'invalid_signature'; status: 401; message: string }
	| { outcome: 'malformed'; status: 400; message: string }
	| { outcome: 'stale'; status: 400; message: string; event: WebhookEvent }
	| { outcome: 'error'; status: 500; event: WebhookEvent; error: unknown };

const DEFAULT_LEASE_MS = 60_000;

/**
 * Verify, parse, and process a webhook exactly once. Framework-agnostic: pass the raw body
 * bytes and the request headers, send back `result.status`.
 *
 * Status codes are chosen for the provider's retry logic: 200 stops retries (processed, or
 * already processed), 409 and 500 ask for a retry (another delivery holds the event, or the
 * handler threw), 400 and 401 reject a request that will never succeed.
 */
export async function handleWebhook<Ctx>(
	rawBody: string | Uint8Array,
	headers: HeadersInput,
	options: HandleOptions<Ctx>,
): Promise<HandleResult> {
	const body = toBytes(rawBody);
	let event: WebhookEvent;
	try {
		event = verifyAndParse(options.provider, body, headers, options.secret);
	} catch (error) {
		if (error instanceof WebhookError && error.code === 'invalid_signature') {
			return { outcome: 'invalid_signature', status: 401, message: error.message };
		}
		if (error instanceof WebhookError)
			return { outcome: 'malformed', status: 400, message: error.message };
		throw error;
	}

	const staleness = checkFreshness(event, options);
	if (staleness) return { outcome: 'stale', status: 400, message: staleness, event };

	try {
		const result = await options.store.run(
			event.key,
			async (ctx) => {
				await options.onEvent(event, ctx);
			},
			{ leaseMs: options.leaseMs ?? DEFAULT_LEASE_MS },
		);
		if (result.status === 'processed') return { outcome: 'processed', status: 200, event };
		if (result.status === 'duplicate') return { outcome: 'duplicate', status: 200, event };
		return { outcome: 'in_flight', status: 409, event };
	} catch (error) {
		options.onError?.(error, event);
		return { outcome: 'error', status: 500, event, error };
	}
}

/** Verify the signature, then parse. Throws `WebhookError`. */
export function verifyAndParse(
	provider: Provider,
	body: Buffer,
	headers: HeadersInput,
	secret: string,
): WebhookEvent {
	if (provider === 'paystack') {
		if (!verifyPaystackSignature(body, getHeader(headers, PAYSTACK_SIGNATURE_HEADER), secret)) {
			throw new WebhookError(
				'invalid_signature',
				`Missing or invalid ${PAYSTACK_SIGNATURE_HEADER}`,
			);
		}
		return parsePaystackEvent(body);
	}
	if (provider === 'flutterwave') {
		if (!verifyFlutterwaveSignature(getHeader(headers, FLUTTERWAVE_SIGNATURE_HEADER), secret)) {
			throw new WebhookError(
				'invalid_signature',
				`Missing or invalid ${FLUTTERWAVE_SIGNATURE_HEADER}`,
			);
		}
		return parseFlutterwaveEvent(body);
	}
	throw new Error(`Unsupported provider: ${String(provider)}`);
}

function checkFreshness(
	event: WebhookEvent,
	options: Pick<HandleOptions<unknown>, 'maxAgeMs' | 'maxFutureSkewMs' | 'now'>,
): string | null {
	if (!event.occurredAt) return null;
	const now = (options.now ?? Date.now)();
	const at = event.occurredAt.getTime();
	if (options.maxAgeMs !== undefined && now - at > options.maxAgeMs) {
		return `Event is older than maxAgeMs (${options.maxAgeMs} ms)`;
	}
	if (options.maxFutureSkewMs !== undefined && at - now > options.maxFutureSkewMs) {
		return `Event is timestamped more than maxFutureSkewMs (${options.maxFutureSkewMs} ms) ahead`;
	}
	return null;
}
