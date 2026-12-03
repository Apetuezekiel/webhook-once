import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	type PgQueryable,
	type WebhookEvent,
	handleWebhook,
	postgresSchema,
	postgresStore,
	postgresTransactionalStore,
} from '../../src/index.js';
import { PAYSTACK_SECRET, paystackRequest } from '../helpers.js';
import { freshId, storeContract } from '../store-contract.js';

const url = process.env.DATABASE_URL;
const pool = url ? new pg.Pool({ connectionString: url, max: 20 }) : null;

// Skipped without DATABASE_URL. CI always sets it.
describe.skipIf(!pool)('Postgres stores against a real database', () => {
	const db = pool as pg.Pool;

	beforeAll(async () => {
		await db.query(postgresSchema());
		await db.query(`CREATE TABLE IF NOT EXISTS ledger (
			id serial PRIMARY KEY,
			event_key text NOT NULL,
			amount_minor bigint NOT NULL
		)`);
	});

	afterAll(async () => {
		await db.end();
	});

	describe('postgresStore (lease)', () => {
		storeContract(() => postgresStore(db));

		it('rejects an unsafe table name', () => {
			expect(() => postgresStore(db, { table: 'events; drop table ledger' })).toThrow(
				'Invalid table name',
			);
		});

		it('creates its table with ensureSchema', async () => {
			const store = postgresStore(db, { table: 'webhook_once_custom' });
			await store.ensureSchema();
			const { rows } = await db.query(`SELECT to_regclass('webhook_once_custom') AS t`);
			expect(rows[0]?.t).toBe('webhook_once_custom');
		});
	});

	describe('postgresTransactionalStore', () => {
		const store = postgresTransactionalStore(db);

		async function ledgerRows(key: string) {
			const { rows } = await db.query('SELECT amount_minor FROM ledger WHERE event_key = $1', [
				key,
			]);
			return rows;
		}

		it('writes the ledger row exactly once across 50 parallel deliveries', async () => {
			const id = freshId();
			const key = `paystack:charge.success:${id}`;
			const { body, headers } = paystackRequest({ id });
			const results = await Promise.all(
				Array.from({ length: 50 }, () =>
					handleWebhook(body, headers, {
						provider: 'paystack',
						secret: PAYSTACK_SECRET,
						store,
						onEvent: async (event, tx) => {
							await tx.query('INSERT INTO ledger (event_key, amount_minor) VALUES ($1, $2)', [
								event.key,
								event.amountMinor,
							]);
							await new Promise((r) => setTimeout(r, 20));
						},
					}),
				),
			);
			expect(results.filter((r) => r.outcome === 'processed')).toHaveLength(1);
			expect(results.filter((r) => r.outcome === 'duplicate')).toHaveLength(49);
			expect(await ledgerRows(key)).toEqual([{ amount_minor: '150000' }]);
		});

		it('rolls back the dedupe row with the handler, so the retry credits once', async () => {
			const id = freshId();
			const key = `paystack:charge.success:${id}`;
			const { body, headers } = paystackRequest({ id });
			let attempt = 0;
			const options = {
				provider: 'paystack' as const,
				secret: PAYSTACK_SECRET,
				store,
				onEvent: async (event: WebhookEvent, tx: PgQueryable) => {
					attempt += 1;
					await tx.query('INSERT INTO ledger (event_key, amount_minor) VALUES ($1, $2)', [
						event.key,
						event.amountMinor,
					]);
					if (attempt === 1) throw new Error('crash after the ledger write, before commit');
				},
			};
			const first = await handleWebhook(body, headers, options);
			expect(first.outcome).toBe('error');
			expect(await ledgerRows(key)).toEqual([]);
			expect((await handleWebhook(body, headers, options)).outcome).toBe('processed');
			expect((await handleWebhook(body, headers, options)).outcome).toBe('duplicate');
			expect(await ledgerRows(key)).toEqual([{ amount_minor: '150000' }]);
		});
	});
});
