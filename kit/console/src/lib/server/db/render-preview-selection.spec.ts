import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from './testing.js';

let database: TestDatabase;

beforeAll(async () => { database = await createTestDatabase(); }, 30_000);
afterAll(async () => { await database?.db.close(); });

describe('render preview selection SQL boundary', () => {
	it('keeps legacy jobs unenrolled and defines one full-source serialization key', async () => {
		const columns = await database.db.query<{ column_name: string; is_nullable: string }>("select column_name,is_nullable from information_schema.columns where table_schema='private' and table_name='render_validation_jobs' and column_name='request_sequence'");
		expect(columns.rows).toEqual([{ column_name: 'request_sequence', is_nullable: 'YES' }]);
		const key = await database.db.query<{ definition: string }>("select pg_get_constraintdef(oid) definition from pg_constraint where conrelid='private.render_preview_selections'::regclass and contype='p'");
		expect(key.rows[0]!.definition).toContain('client_id, compile_job_id, table_version, content_hash, source_digest');
		expect((await database.db.query<{ count: string }>('select count(*)::text count from private.render_preview_selections')).rows[0]!.count).toBe('0');
	});

	it('preserves the legacy completion signature and adds an exact v2 completion', async () => {
		for (const signature of [
			'private.request_rendered_validation_job(text,text,uuid)',
			'private.claim_rendered_validation_job(uuid,text)',
			'private.load_rendered_validation_job(uuid,uuid)',
			'private.complete_rendered_validation_job(uuid,uuid,text,text,text,text,text)'
		]) expect((await database.db.query<{ present: boolean }>('select to_regprocedure($1) is not null present',[signature])).rows[0]!.present).toBe(true);
		expect((await database.db.query<{ present: boolean }>('select to_regprocedure($1) is not null present',['private.complete_exact_rendered_validation_job(uuid,uuid,text,text,text,text,text,text)'])).rows[0]!.present).toBe(true);
		const result = await database.db.query<{ source: string }>("select pg_get_function_result('private.request_rendered_validation_job(text,text,uuid)'::regprocedure) source");
		expect(result.rows[0]!.source).not.toContain('request_sequence');
	});

	it('makes current/history browser reads narrow and keeps fence writes service-only', async () => {
		for (const signature of ['public.read_current_render_preview(text,text)','public.read_render_preview_history(text,uuid)']) {
			expect((await database.db.query<{ allowed: boolean }>('select has_function_privilege(\'authenticated\',$1,\'EXECUTE\') allowed',[signature])).rows[0]!.allowed).toBe(true);
			expect((await database.db.query<{ allowed: boolean }>('select has_function_privilege(\'anon\',$1,\'EXECUTE\') allowed',[signature])).rows[0]!.allowed).toBe(false);
		}
		const fence='private.record_render_preview_cutover(text,uuid,text,text,text,text)';
		expect((await database.db.query<{ allowed: boolean }>('select has_function_privilege(\'authenticated\',$1,\'EXECUTE\') allowed',[fence])).rows[0]!.allowed).toBe(false);
		expect((await database.db.query<{ allowed: boolean }>('select has_function_privilege(\'aisles_renderer\',$1,\'EXECUTE\') allowed',[fence])).rows[0]!.allowed).toBe(true);
		const reconcile='private.reconcile_rendered_validation_completion(uuid,uuid,text,text,text,text,text)';
		expect((await database.db.query<{ allowed: boolean }>('select has_function_privilege(\'authenticated\',$1,\'EXECUTE\') allowed',[reconcile])).rows[0]!.allowed).toBe(false);
		expect((await database.db.query<{ allowed: boolean }>('select has_function_privilege(\'aisles_renderer\',$1,\'EXECUTE\') allowed',[reconcile])).rows[0]!.allowed).toBe(true);
	});

	it('limits selection to the exact v2 completion and preserves exact-source table lookup', async () => {
		const completion=(await database.db.query<{ source:string }>("select pg_get_functiondef('private.complete_rendered_validation_job(uuid,uuid,text,text,text,text,text)'::regprocedure) source")).rows[0]!.source;
		expect(completion).not.toMatch(/selected_request_sequence/);
		const exact=(await database.db.query<{ source:string }>("select pg_get_functiondef('private.complete_exact_rendered_validation_job(uuid,uuid,text,text,text,text,text,text)'::regprocedure) source")).rows[0]!.source;
		expect(exact).toMatch(/evidence_version.*exact-render-v2/);
		expect(exact).toMatch(/s\.selected_request_sequence\s*<\s*job\.request_sequence/);
		const current=(await database.db.query<{ source:string }>("select pg_get_functiondef('private.read_current_render_preview(text,text)'::regprocedure) source")).rows[0]!.source;
		expect(current).toMatch(/matches\s*>\s*1/);
		expect(current).toContain("'cutover-required'");
		expect(current).not.toContain('legacy-table-prefix');
	});
});
