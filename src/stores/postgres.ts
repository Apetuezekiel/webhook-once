import { newToken } from '../crypto.js';
import type { IdempotencyStore, RunResult } from '../types.js';

/** Anything with node-postgres's `query` shape: a `pg.Pool`, a `pg.Client`, or a pool client. */
export interface PgQueryable {
	query(
		text: string,
		values?: unknown[],
	): Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
}

/** A `pg.Pool`, or anything that hands out a dedicated client for a transaction. */
export interface PgPoolLike extends PgQueryable {
	connect(): Promise<PgQueryable & { release(error?: Error | boolean): void }>;
}

export interface PostgresStoreOptions {
	/** Table name, optionally schema-qualified. Default `webhook_once_events`. */
	table?: string;
}

const IDENTIFIER = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/;

function tableName(options: PostgresStoreOptions): string {
	const table = options.table ?? 'webhook_once_events';
	if (!IDENTIFIER.test(table)) throw new Error(`Invalid table name: ${table}`);
	return table;
}

/** DDL for the dedupe table. Run once, or call `ensureSchema()` on either Postgres store. */
export function postgresSchema(options: PostgresStoreOptions = {}): string {
	const table = tableName(options);
	return `CREATE TABLE IF NOT EXISTS ${table} (
  key text PRIMARY KEY,
  status text NOT NULL CHECK (status IN ('processing', 'done')),
  token text NOT NULL,
  locked_until timestamptz NOT NULL,
  completed_at timestamptz
)`;
}

/**
 * Lease-based Postgres store: claim a row, run the handler, mark it done. Each step is one
 * atomic statement, so it is safe across any number of processes. Use it when the handler's
 * side effects live outside this database (an email, a third-party API). When they live in the
 * same database, prefer `postgresTransactionalStore`, which closes the crash window between
 * "side effect committed" and "marked done".
 */
export function postgresStore(
	db: PgQueryable,
	options: PostgresStoreOptions = {},
): IdempotencyStore & { ensureSchema(): Promise<void> } {
	const table = tableName(options);
	// Insert a claim, or take over a claim whose lease has expired. A 'done' row never matches the
	// WHERE, so it is never reclaimed; a live 'processing' row is left alone too.
	const claimSql = `INSERT INTO ${table} (key, status, token, locked_until)
VALUES ($1, 'processing', $2, now() + $3 * interval '1 millisecond')
ON CONFLICT (key) DO UPDATE SET token = EXCLUDED.token, locked_until = EXCLUDED.locked_until
WHERE ${table}.status = 'processing' AND ${table}.locked_until < now()
RETURNING key`;

	return {
		async ensureSchema() {
			await db.query(postgresSchema(options));
		},
		async run<T>(
			key: string,
			fn: (ctx: undefined) => Promise<T>,
			{ leaseMs }: { leaseMs: number },
		): Promise<RunResult<T>> {
			const token = newToken();
			const claimed = await db.query(claimSql, [key, token, leaseMs]);
			if (claimed.rowCount !== 1) {
				const existing = await db.query(`SELECT status FROM ${table} WHERE key = $1`, [key]);
				return existing.rows[0]?.status === 'done'
					? { status: 'duplicate' }
					: { status: 'in_flight' };
			}
			let value: T;
			try {
				value = await fn(undefined);
			} catch (error) {
				await db.query(
					`DELETE FROM ${table} WHERE key = $1 AND token = $2 AND status = 'processing'`,
					[key, token],
				);
				throw error;
			}
			await db.query(
				`UPDATE ${table} SET status = 'done', completed_at = now() WHERE key = $1 AND token = $2 AND status = 'processing'`,
				[key, token],
			);
			return { status: 'processed', value };
		},
	};
}

/**
 * Transactional Postgres store: the dedupe row and the handler's own writes commit in one
 * transaction. The handler receives the transaction's client and must do its writes through it.
 *
 * A duplicate delivery that arrives mid-flight blocks on the row's unique index until the first
 * transaction ends: if it committed, the duplicate sees the row and skips; if it rolled back,
 * the duplicate proceeds as the first. Either way the ledger write happens exactly once.
 */
export function postgresTransactionalStore(
	pool: PgPoolLike,
	options: PostgresStoreOptions = {},
): IdempotencyStore<PgQueryable> & { ensureSchema(): Promise<void> } {
	const table = tableName(options);
	const insertSql = `INSERT INTO ${table} (key, status, token, locked_until, completed_at)
VALUES ($1, 'done', $2, now(), now())
ON CONFLICT (key) DO NOTHING
RETURNING key`;

	return {
		async ensureSchema() {
			await pool.query(postgresSchema(options));
		},
		async run<T>(key: string, fn: (tx: PgQueryable) => Promise<T>): Promise<RunResult<T>> {
			const client = await pool.connect();
			// Destroy the connection only if ROLLBACK itself failed: it may be stuck mid-transaction.
			let broken = false;
			try {
				await client.query('BEGIN');
				const inserted = await client.query(insertSql, [key, newToken()]);
				if (inserted.rowCount !== 1) {
					await client.query('ROLLBACK');
					return { status: 'duplicate' };
				}
				const value = await fn(client);
				await client.query('COMMIT');
				return { status: 'processed', value };
			} catch (error) {
				await client.query('ROLLBACK').catch(() => {
					broken = true;
				});
				throw error;
			} finally {
				client.release(broken);
			}
		},
	};
}
