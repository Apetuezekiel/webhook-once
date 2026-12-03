export type Provider = 'paystack' | 'flutterwave';

/** A verified webhook, normalized across providers. */
export interface WebhookEvent {
	provider: Provider;
	/** Provider event name, e.g. `charge.success` (Paystack) or `charge.completed` (Flutterwave). */
	type: string;
	/** Idempotency key: `<provider>:<type>:<id>`. One key is processed at most once. */
	key: string;
	/** The provider's id for the event subject (`data.id`), as a string. */
	id: string;
	/** Merchant reference: Paystack `data.reference`, Flutterwave `data.tx_ref`. */
	reference: string | null;
	/** Amount in the currency's minor unit (kobo, cents), or null when the event carries none. */
	amountMinor: number | null;
	/** ISO 4217 code, upper case. */
	currency: string | null;
	/** When the provider says the event happened, or null when the payload has no usable timestamp. */
	occurredAt: Date | null;
	/** The provider's `data` object, untouched. */
	data: Record<string, unknown>;
	/** The whole parsed body, untouched. */
	payload: Record<string, unknown>;
}

export type RunResult<T> =
	| { status: 'processed'; value: T }
	| { status: 'duplicate' }
	| { status: 'in_flight' };

/**
 * Runs `fn` at most once per key.
 *
 * `Ctx` is what the store hands to `fn`: nothing for the lease-based stores, and a
 * transaction-bound client for the Postgres transactional store, so the caller's own
 * writes commit or roll back together with the dedupe record.
 */
export interface IdempotencyStore<Ctx = undefined> {
	run<T>(
		key: string,
		fn: (ctx: Ctx) => Promise<T>,
		options: { leaseMs: number },
	): Promise<RunResult<T>>;
}

export type HeadersInput = Headers | Record<string, string | string[] | undefined>;
