import { parseRenderedValidationInput } from 'aisles-core/rendered-validation-input';
import postgres from 'postgres';
import type { Completion, CompletionReconciliation, RendererJobStore } from './coordinator.js';

/** A restricted renderer login supplies this executor. Never use an admin or browser connection. */
export type RendererPrivateQuery = (statement: string, parameters: readonly string[]) => Promise<readonly unknown[]>;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function row(rows: readonly unknown[]): Record<string, unknown> | null {
	return rows.length === 1 && rows[0] !== null && typeof rows[0] === 'object' && !Array.isArray(rows[0])
		? rows[0] as Record<string, unknown> : null;
}
function identity(jobId: string, claimId?: string): void {
	if (!uuid.test(jobId) || (claimId !== undefined && !uuid.test(claimId))) throw new Error('invalid_renderer_identity');
}
const sha256 = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const timestamp = (value: unknown): value is string | Date =>
	(value instanceof Date && !Number.isNaN(value.valueOf())) || (typeof value === 'string' && !Number.isNaN(Date.parse(value)));
function reconciliation(saved: Record<string, unknown> | null, input: Completion): CompletionReconciliation | null {
	if (!saved || saved.job_id !== input.jobId || typeof saved.status !== 'string') return null;
	if (saved.reconciliation_status === 'not-committed') {
		return saved.result_digest === null && saved.result_reference === null && saved.completed_at === null
			&& saved.raw_source_sha256 === null && saved.evidence_version === null ? { status: 'not-committed' } : null;
	}
	if (!timestamp(saved.completed_at)) return null;
	if (saved.reconciliation_status === 'matched') {
		return saved.status === 'passed' && saved.result_digest === input.resultDigest && saved.result_reference === input.resultReference
			&& saved.raw_source_sha256 === input.rawSourceSha256 && saved.evidence_version === 'exact-render-v2' ? { status: 'matched' } : null;
	}
	if (saved.reconciliation_status === 'conflict') {
		return sha256(saved.result_digest) && typeof saved.result_reference === 'string' && (sha256(saved.raw_source_sha256) || saved.raw_source_sha256 === null)
			&& (saved.evidence_version === 'exact-render-v2' || saved.evidence_version === null) ? { status: 'conflict' } : null;
	}
	return null;
}

/** Fixed, parameterized private calls. PostgreSQL retains current requester and service-claim authority. */
export class PostgresRendererJobStore implements RendererJobStore {
	constructor(private readonly query: RendererPrivateQuery) {}
	async claim(jobId: string, claimRequestId: string) {
		identity(jobId);
		if (!claimRequestId || claimRequestId.trim() !== claimRequestId || claimRequestId.length > 128) throw new Error('invalid_claim_request');
		const saved = row(await this.query('select * from private.claim_rendered_validation_job($1,$2)', [jobId, claimRequestId]));
		if (!saved || saved.job_id !== jobId || typeof saved.claim_id !== 'string' || !uuid.test(saved.claim_id)) return null;
		return { claimId: saved.claim_id };
	}
	async load(jobId: string, claimId: string) {
		identity(jobId, claimId);
		return parseRenderedValidationInput(row(await this.query('select * from private.load_rendered_validation_job($1,$2)', [jobId, claimId])), { jobId, claimId });
	}

	async complete(input: Completion) {
		identity(input.jobId, input.claimId);
		if (!/^[0-9a-f]{64}$/.test(input.rawSourceSha256)) throw new Error('invalid_raw_source_sha256');
		const saved = row(await this.query('select * from private.complete_exact_rendered_validation_job($1,$2,$3,$4,$5,$6,$7,$8)', [
			input.jobId, input.claimId, input.completionRequestId, input.serviceOutcome, input.validationStatus, input.resultDigest, input.resultReference, input.rawSourceSha256,
		]));
		if (!saved || saved.job_id !== input.jobId || saved.status !== 'passed'
			|| saved.result_digest !== input.resultDigest || saved.result_reference !== input.resultReference || saved.raw_source_sha256 !== input.rawSourceSha256) return null;
		return { resultDigest: input.resultDigest, resultReference: input.resultReference, rawSourceSha256: input.rawSourceSha256 };
	}

	async reconcile(input: Completion) {
		identity(input.jobId, input.claimId);
		if (!/^[0-9a-f]{64}$/.test(input.rawSourceSha256)) throw new Error('invalid_raw_source_sha256');
		return reconciliation(row(await this.query('select * from private.reconcile_exact_rendered_validation_completion($1,$2,$3,$4,$5,$6,$7,$8)', [
			input.jobId, input.claimId, input.completionRequestId, input.serviceOutcome, input.validationStatus, input.resultDigest, input.resultReference, input.rawSourceSha256,
		])), input);
	}
}

export type SessionIdentity = { session_user: unknown; current_user: unknown; restricted_usage: unknown; rolcanlogin: unknown; rolsuper: unknown; rolbypassrls: unknown; rolcreaterole: unknown; rolcreatedb: unknown; rolreplication: unknown };
/** Keep this separate from transport so every adverse identity is unit-testable. */
export function restrictedRendererIdentity(value: SessionIdentity | undefined, expectedLogin: string): boolean {
	return value?.session_user === expectedLogin && value.current_user === expectedLogin && value.restricted_usage === true
		&& value.rolcanlogin === true && value.rolsuper === false && value.rolbypassrls === false && value.rolcreaterole === false && value.rolcreatedb === false && value.rolreplication === false;
}

/**
 * Opens one direct restricted-login connection per operation.  This is kept
 * intentionally parallel to Core's compile-job store: a long-lived client or
 * query cache could replay a physical-call grant after it has been revoked.
 */
export function createPostgresRendererJobStore(connectionString: string, expectedLogin: string): RendererJobStore {
	if (!connectionString || !expectedLogin || !/^[a-z_][a-z0-9_]*$/i.test(expectedLogin)) throw new Error('invalid_renderer_database_configuration');
	const use = async <T>(operation: (store: PostgresRendererJobStore) => Promise<T>): Promise<T> => {
		const sql = postgres(connectionString, { max: 1, connect_timeout: 5, fetch_types: false, prepare: true, connection: { statement_timeout: 10_000 }, onnotice() {} });
		try {
			const identities = await sql<SessionIdentity[]>`select session_user, current_user, pg_has_role(session_user, 'aisles_renderer', 'USAGE') as restricted_usage, r.rolcanlogin, r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb, r.rolreplication from pg_roles r where r.rolname = session_user`;
			const identity = identities.length === 1 ? identities[0] : undefined;
			if (!restrictedRendererIdentity(identity, expectedLogin)) {
				throw new Error('restricted_renderer_login_required');
			}
			return await operation(new PostgresRendererJobStore(async (statement, parameters) => sql.unsafe(statement, [...parameters] as string[], { prepare: true })));
		} finally {
			await sql.end({ timeout: 5 });
		}
	};
	return {
		claim: (jobId, claimRequestId) => use(store => store.claim(jobId, claimRequestId)),
		load: (jobId, claimId) => use(store => store.load(jobId, claimId)),
		complete: input => use(store => store.complete(input)),
		reconcile: input => use(store => store.reconcile(input)),
	};
}
