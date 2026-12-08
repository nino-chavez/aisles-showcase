import postgres from 'postgres';
import type { PublicationReviewRequest } from 'aisles-core';
import type { OperatorAuthority } from './operator-authority';

export interface PublicationStore {
	readRender(actor: OperatorAuthority, jobId: string): Promise<unknown>;
	readReview(actor: OperatorAuthority, reviewId: string): Promise<unknown>;
	recordReview(actor: OperatorAuthority, request: PublicationReviewRequest): Promise<unknown>;
	close(): Promise<void>;
}

/** Only the restricted publisher connection may call these private functions. */
export function publicationStore(connectionString: string): PublicationStore {
	const sql = postgres(connectionString, { max: 1, fetch_types: false, prepare: true, connect_timeout: 2 });
	async function call(actor: OperatorAuthority, statement: string, parameters: postgres.JSONValue[]): Promise<unknown> {
		return sql.begin(async tx => {
			await tx`select set_config('statement_timeout','5s',true), set_config('lock_timeout','1s',true), set_config('transaction_timeout','8s',true)`;
			const [identity] = await tx`select session_user=current_user as same_user,
				pg_has_role(current_user,'aisles_publisher','member') as member,
				(select rolsuper or rolbypassrls from pg_roles where rolname=current_user) as elevated`;
			if (!identity?.same_user || !identity.member || identity.elevated !== false) throw new Error('restricted_publication_connection_required');
			await tx`select set_config('aisles.client_id',${actor.clientId},true)`;
			const rows = await tx.unsafe(statement, parameters);
			if (rows.length !== 1 || new TextEncoder().encode(JSON.stringify(rows)).byteLength > 64_000) throw new Error('publication_result_invalid');
			return rows[0]!.value;
		});
	}
	return {
		readRender: (actor, jobId) => call(actor, 'select private.read_publication_render($1,$2::uuid,$3::uuid,$4::uuid) as value', [actor.clientId, jobId, actor.userId, actor.sessionId]),
		readReview: (actor, reviewId) => call(actor, 'select private.read_publication_review($1,$2::uuid,$3::uuid,$4::uuid) as value', [actor.clientId, reviewId, actor.userId, actor.sessionId]),
		recordReview: (actor, request) => call(actor, 'select private.record_publication_review($1,$2::uuid,$3::uuid,$4::jsonb) as value', [actor.clientId, actor.userId, actor.sessionId, request]),
		close: () => sql.end({ timeout: 1 })
	};
}
