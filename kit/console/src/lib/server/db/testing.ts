// Test-only. A real Postgres (PGlite) with the minimal Supabase stand-ins the migrations expect, and every
// migration applied in order, so row-level security is tested against the policies as written.
import { PGlite } from '@electric-sql/pglite';

// Every migration's SQL, loaded by the test runner (Vite), in file-name order.
const MIGRATIONS = import.meta.glob<string>('/supabase/migrations/*.sql', { query: '?raw', import: 'default', eager: true });
const PG_CRON_SECTION = /^create extension if not exists pg_cron;[\s\S]*$/m;

const SUPABASE_STAND_INS = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema auth;
grant usage on schema auth to anon, authenticated;
create table auth.users (id uuid primary key);
create table auth.sessions (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  not_after timestamptz
);
-- As Supabase does: the caller's claims arrive in request.jwt.claims for the transaction.
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(auth.jwt() ->> 'sub', '')::uuid
$$;
grant execute on function auth.jwt(), auth.uid() to anon, authenticated;
`;

export type Caller =
	| { role: 'authenticated'; userId: string; sessionId?: string; claims?: Record<string, unknown> }
	| { role: 'anon'; claims?: Record<string, unknown> };

export interface TestDatabase {
	db: PGlite;
	/** Runs `fn` as the caller inside a transaction that is always rolled back. */
	as<T>(caller: Caller, fn: (db: PGlite) => Promise<T>): Promise<T>;
}

export async function createTestDatabase(): Promise<TestDatabase> {
	const db = new PGlite();
	await db.exec(SUPABASE_STAND_INS);
	const files = Object.keys(MIGRATIONS).sort();
	if (files.length === 0) throw new Error('no migrations found under supabase/migrations');
	for (const file of files) {
		// PGlite does not ship pg_cron. The real-Postgres measurement harness executes every
		// cron migration tail separately; PGlite still applies its schema and function changes.
		const sql = MIGRATIONS[file]!.replace(PG_CRON_SECTION, '');
		await db.exec(sql);
	}
	return {
		db,
		async as(caller, fn) {
			const claims =
				caller.role === 'anon'
					? { role: 'anon', ...caller.claims }
					: { sub: caller.userId, role: 'authenticated', ...caller.claims, ...(caller.sessionId ? { session_id: caller.sessionId } : {}) };
			await db.exec('begin');
			try {
				await db.query(`set local role ${caller.role}`);
				await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
				return await fn(db);
			} finally {
				await db.exec('rollback');
			}
		}
	};
}
