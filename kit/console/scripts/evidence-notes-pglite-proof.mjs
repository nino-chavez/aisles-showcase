// SQL-only proof: applies every migration in an in-process PGlite database.
// It does not exercise Core's Durable Object result producer or a served route.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const migrations = (await readdir('supabase/migrations')).filter(name => name.endsWith('.sql')).sort();
const db = await PGlite.create({ extensions: { pgcrypto } });
const withoutCron = sql => sql.replace(/^create extension if not exists pg_cron;[\s\S]*$/m, '-- pg_cron is hosted-only');

try {
	await db.exec(`
		create role anon nologin; create role authenticated nologin; create role service_role nologin;
		create schema auth; grant usage on schema auth to anon, authenticated;
		create table auth.users(id uuid primary key);
		create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id),not_after timestamptz);
		create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
		create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt()->>'sub','')::uuid $$;
	`);
	for (const migration of migrations) await db.exec(withoutCron(await readFile(`supabase/migrations/${migration}`, 'utf8')));
	const [{ notes, decisions, save, list, decide }] = (await db.query(`select
		to_regclass('private.evidence_notes') is not null as notes,
		to_regclass('private.evidence_decisions') is not null as decisions,
		to_regprocedure('public.save_evidence_note(text,jsonb)') is not null as save,
		to_regprocedure('public.list_evidence_notes(text)') is not null as list,
		to_regprocedure('public.record_evidence_decision(text,jsonb)') is not null as decide`)).rows;
	assert.deepEqual({ notes, decisions, save, list, decide }, { notes: true, decisions: true, save: true, list: true, decide: true });
	console.log(JSON.stringify({ status: 'passed', proof: 'SQL-only', migrations: migrations.length, durableObjectResultProducer: 'not exercised', servedRoute: 'not exercised' }));
} finally { await db.close(); }
