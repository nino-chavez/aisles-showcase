import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from './testing.js';

let database: TestDatabase;
beforeAll(async () => { database = await createTestDatabase(); }, 30_000);
afterAll(async () => { await database?.db.close(); });

describe('publication review SQL boundary', () => {
	it('keeps the review ledger private, immutable, and publisher-only', async () => {
		const db = database.db;
		for (const signature of [
			'private.read_publication_render(text,uuid,uuid,uuid)',
			'private.record_publication_review(text,uuid,uuid,jsonb)',
			'private.read_publication_review(text,uuid,uuid,uuid)',
			'private.check_publication_actor(text,uuid,uuid)'
		]) {
			expect((await db.query<{ allowed: boolean }>("select has_function_privilege('authenticated',$1,'EXECUTE') allowed", [signature])).rows[0]!.allowed).toBe(false);
			expect((await db.query<{ allowed: boolean }>("select has_function_privilege('aisles_publisher',$1,'EXECUTE') allowed", [signature])).rows[0]!.allowed).toBe(true);
		}
		expect((await db.query<{ allowed: boolean }>("select has_function_privilege('anon','private.complete_exact_rendered_validation_job(uuid,uuid,text,text,text,text,text,text)','EXECUTE') allowed")).rows[0]!.allowed).toBe(false);
		for (const role of ['anon', 'authenticated', 'aisles_publisher', 'aisles_renderer']) {
			expect((await db.query<{ allowed: boolean }>("select has_function_privilege($1,'private.reconcile_exact_rendered_validation_completion(uuid,uuid,text,text,text,text,text,text)','EXECUTE') allowed", [role])).rows[0]!.allowed).toBe(role === 'aisles_renderer');
		}
		expect((await db.query<{ allowed: boolean }>("select has_table_privilege('authenticated','private.publication_reviews','SELECT') allowed")).rows[0]!.allowed).toBe(false);
		const triggers = await db.query<{ tgname: string }>("select tgname from pg_trigger where tgrelid='private.publication_reviews'::regclass and not tgisinternal order by tgname");
		expect(triggers.rows.map((row) => row.tgname)).toEqual(['publication_reviews_immutable', 'publication_reviews_no_truncate']);
	});

	it('requires v2 raw source identity for review and does not change legacy saved-job shape', async () => {
		const db = database.db;
		const legacy = (await db.query<{ source: string }>("select pg_get_functiondef('private.complete_rendered_validation_job(uuid,uuid,text,text,text,text,text)'::regprocedure) source")).rows[0]!.source;
		const exact = (await db.query<{ source: string }>("select pg_get_functiondef('private.complete_exact_rendered_validation_job(uuid,uuid,text,text,text,text,text,text)'::regprocedure) source")).rows[0]!.source;
		const review = (await db.query<{ source: string }>("select pg_get_functiondef('private.record_publication_review(text,uuid,uuid,jsonb)'::regprocedure) source")).rows[0]!.source;
		expect(legacy).not.toContain('evidence_version');
		expect(exact).toContain('p_raw_source_sha256');
		expect(review).toContain('exact-render-v2');
		expect(review).toContain('entire-exact-render-bundle');
	});
});
