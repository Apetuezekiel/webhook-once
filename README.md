# webhook-once

Verify Paystack and Flutterwave webhooks and process each event exactly once.

Payment providers deliver webhooks **at least once**. They retry on timeouts, on 5xx responses, and sometimes for no visible reason, and two copies of the same event can arrive at the same moment. A handler that credits a wallet on `charge.success` will, sooner or later, credit it twice. `webhook-once` puts the three things every payment webhook needs behind one call:

1. **Signature verification** over the raw request bytes, in constant time.
2. **Idempotency** that holds under concurrent deliveries, across any number of processes.
3. **Status codes chosen for the provider's retry logic**, so failures are retried and successes are not.

Zero runtime dependencies. Redis and Postgres clients are passed in, so you keep the ones you already use.

```bash
npm install webhook-once
```

## Quick start: Next.js route handler

```ts
// app/api/webhooks/paystack/route.ts
import { createWebhookHandler, postgresTransactionalStore } from 'webhook-once';
import { pool } from '@/lib/db'; // a pg.Pool

const store = postgresTransactionalStore(pool);

export const POST = createWebhookHandler({
  provider: 'paystack',
  secret: process.env.PAYSTACK_SECRET_KEY!,
  store,
  onEvent: async (event, tx) => {
    if (event.type !== 'charge.success') return;
    // `tx` is the transaction the dedupe row lives in. Write through it, and the credit
    // and the "already processed" record commit together, or not at all.
    await tx.query(
      'UPDATE wallets SET balance_minor = balance_minor + $1 WHERE reference = $2',
      [event.amountMinor, event.reference],
    );
  },
});
```

The same handler works in Hono, Bun, Deno and Cloudflare Workers: it is `(Request) => Promise<Response>`.

## Express

```ts
import express from 'express';
import { createExpressHandler, redisStore } from 'webhook-once';
import { Redis } from 'ioredis';

const app = express();
app.post(
  '/webhooks/flutterwave',
  express.raw({ type: 'application/json' }), // raw bytes, not express.json()
  createExpressHandler({
    provider: 'flutterwave',
    secret: process.env.FLW_SECRET_HASH!,
    store: redisStore(new Redis(process.env.REDIS_URL!)),
    onEvent: async (event) => {
      await fulfilOrder(event.reference, event.amountMinor);
    },
  }),
);
```

`express.json()` re-serialises the body, which changes its bytes, so every Paystack signature would fail. The adapter returns a 500 that names the fix if it receives a parsed body.

## Any other framework

```ts
import { handleWebhook } from 'webhook-once';

const result = await handleWebhook(rawBodyBytes, requestHeaders, options);
reply.status(result.status).send({ outcome: result.outcome });
```

## What you get in `onEvent`

| Field | Paystack | Flutterwave |
|---|---|---|
| `type` | `event`, e.g. `charge.success` | `event`, e.g. `charge.completed` |
| `key` | `paystack:<type>:<data.id>` | `flutterwave:<type>:<data.id>` |
| `reference` | `data.reference` | `data.tx_ref` |
| `amountMinor` | `data.amount` (already kobo) | `data.amount` converted to minor units |
| `currency` | `data.currency`, upper case | `data.currency`, upper case |
| `occurredAt` | `data.paid_at`, else `data.created_at` | `data.created_at` |
| `data`, `payload` | the untouched `data` object and body | same |

Flutterwave sends major units (`1500.5` NGN). The conversion splits the decimal as text instead of multiplying floats, so `1.005` USD becomes `101` cents, not `100`, and it knows which ISO 4217 currencies have zero or three decimals (`XOF`, `UGX`, `KWD` and others). It is exported as `toMinorUnits(amount, currency)`.

## Responses

| Outcome | Status | Meaning | Provider retries? |
|---|---|---|---|
| `processed` | 200 | Verified and handled | No |
| `duplicate` | 200 | Already handled earlier | No |
| `in_flight` | 409 | Another delivery is handling it right now | Yes |
| `error` | 500 | `onEvent` or the store threw; the claim was released | Yes |
| `invalid_signature` | 401 | Missing or wrong signature; `onEvent` never ran | Yes, harmlessly |
| `malformed` | 400 | Signed, but not a usable event | Yes, harmlessly |
| `stale` | 400 | Failed the optional age checks | Yes, harmlessly |

## Choosing a store

| Store | Use when | Guarantee |
|---|---|---|
| `postgresTransactionalStore(pool)` | Your side effects are writes to the same Postgres | **Exactly once.** The dedupe row and your writes commit in one transaction. A concurrent duplicate waits on the row's unique index; if the first commits, it skips, and if the first rolls back, it takes over. |
| `postgresStore(db)` | Side effects live elsewhere (email, a third-party API) | At most one concurrent run per event, across processes. See the lease note below. |
| `redisStore(client)` | Same as above, with Redis already in your stack | Same as above. `SET NX PX` to claim, Lua compare-and-set to finish. |
| `memoryStore()` | Tests and local development | One Node process only. |

For the Postgres stores, create the table once (`await store.ensureSchema()`, or run the SQL from `postgresSchema()` in a migration).

**Leases.** The lease-based stores claim an event for `leaseMs` (default 60 seconds) before running `onEvent`. If the process dies mid-handler, the lease expires and the provider's next retry takes the event over. Every claim carries a random token, and finishing or releasing is a compare-and-set on that token, so a worker that outlived its lease cannot overwrite or delete the claim of the worker that took over. The cost of leases: if `onEvent` runs longer than `leaseMs` and finishes successfully, a retry that arrived after the lease expired may also have run it. Set `leaseMs` above your handler's worst case, and when the side effect is a database write, use the transactional store, which has no such window.

The Redis client follows ioredis's call shape (`set`, `get`, `eval`). For node-redis, the `RedisLike` type's doc comment shows a three-line wrapper.

## Signatures

- **Paystack** signs the exact request bytes with HMAC SHA512, keyed by your secret key, hex encoded in `x-paystack-signature`. Verification happens before the body is parsed.
- **Flutterwave** sends the secret hash you set in its dashboard, verbatim, in `verif-hash`. It is a shared secret rather than a signature over the body: it proves who sent the request, not that the body is unchanged. Flutterwave's own guidance is to re-query the transaction before giving value, and that holds here too.
- Both comparisons are constant time. Both sides are hashed before `timingSafeEqual`, so a wrong-length header does not short-circuit and leak the expected length.

## Optional age checks

```ts
createWebhookHandler({ ..., maxAgeMs: 4 * 24 * 60 * 60 * 1000, maxFutureSkewMs: 5 * 60 * 1000 });
```

Both are off by default. Providers retry for hours or days, and a legitimate retry is still an old event, so a short `maxAgeMs` rejects real payments. Neither provider signs a delivery timestamp, so these checks compare against the event's own `created_at` or `paid_at`: they catch a captured request replayed long after the fact, not a replay within the window. The idempotency key is what makes a replay of an already-processed event harmless.

## Tests

The suite runs every store against the same contract: 50 parallel deliveries of one event run the handler once; a redelivery after success is a duplicate; a delivery during processing gets 409; a handler that throws releases its claim so the retry runs; an expired lease can be taken over and the stale holder cannot clobber the new owner. Redis and Postgres run for real, not mocked:

```bash
npm run services:up      # Redis on 127.0.0.1:6390, Postgres on 127.0.0.1:55440
cp .env.example .env     # or export REDIS_URL and DATABASE_URL
REDIS_URL=redis://127.0.0.1:6390 \
DATABASE_URL=postgres://webhook_once:webhook_once@127.0.0.1:55440/webhook_once_test \
npm test
```

Without those variables the integration files are skipped; CI always sets them. Each guarantee was checked by breaking it on purpose (ignoring a lost `NX` claim, running the handler on a dedupe conflict, dropping the token fence from a release, accepting any signature) and watching the matching tests fail.

## Not in v1

Stripe, calls to the providers' verify-transaction APIs, and framework-specific packages. Issues and pull requests are welcome.

## License

MIT
