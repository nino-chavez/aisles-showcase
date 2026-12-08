import postgres, { type Sql, type TransactionSql } from 'postgres';
import { z } from 'zod';

import { OperatorControlContextSchema, type OperatorControlContext } from '../contracts/operator-control.js';
import { PublicationReviewSchema, reviewQualifiesRender, type PublicationReview } from '../contracts/publication.js';
import { exactRenderedEvidenceExpectation, parseRenderedValidationJob, type RenderedValidationJob } from '../rendered-validation-job.js';
import type { ExactRenderedEvidenceExpectation } from '../rendered-evidence.js';
import { PublicationActorRefusedError } from './operation.js';

const envelopeSchema = z.object({ review: PublicationReviewSchema, job: z.unknown() }).strict();

export interface PublicationReviewEvidence {
  review: PublicationReview;
  job: RenderedValidationJob;
  expectation: ExactRenderedEvidenceExpectation;
}

function jsonValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); }
  catch { return null; }
}

export function parsePublicationReviewEvidence(
  value: unknown,
  expected: { clientId: string; reviewId: string },
): PublicationReviewEvidence | null {
  const envelope = envelopeSchema.safeParse(jsonValue(value));
  if (!envelope.success || envelope.data.review.reviewId !== expected.reviewId
    || envelope.data.review.render.source.clientId !== expected.clientId) return null;
  const job = parseRenderedValidationJob(envelope.data.job, {
    clientId: expected.clientId,
    jobId: envelope.data.review.render.renderRequestId,
  });
  if (job === null) return null;
  const expectation = exactRenderedEvidenceExpectation(job);
  if (expectation === null || !reviewQualifiesRender(envelope.data.review, expectation.render)) return null;
  return { review: envelope.data.review, job, expectation };
}

export function parsePublicationActor(value: unknown, expected: OperatorControlContext): OperatorControlContext | null {
  const actor = OperatorControlContextSchema.safeParse(jsonValue(value));
  return actor.success
    && actor.data.clientId === expected.clientId
    && actor.data.userId === expected.userId
    && actor.data.sessionId === expected.sessionId
    && actor.data.role !== 'merchant'
    ? actor.data : null;
}

export function publicationActorError(error: unknown): unknown {
  // The owned SQL function raises this exact permission error for an absent,
  // revoked or expired actor. Connection/service failures remain unreadable.
  return error instanceof Error && 'code' in error && error.code === '42501'
    && error.message === 'publication actor required' ? new PublicationActorRefusedError() : error;
}

export function publicationActorFromRows(rows: readonly { actor: unknown }[], context: OperatorControlContext): OperatorControlContext {
  if (rows.length !== 1 || new TextEncoder().encode(JSON.stringify(rows[0]?.actor)).byteLength > 8_192) {
    throw new Error('publication actor response unavailable');
  }
  if (!OperatorControlContextSchema.safeParse(jsonValue(rows[0]?.actor)).success) throw new Error('publication actor response unavailable');
  const actor = parsePublicationActor(rows[0]?.actor, context);
  if (actor === null) throw new PublicationActorRefusedError();
  return actor;
}

async function restrictedTransaction<T>(sql: Sql, clientId: string, work: (tx: TransactionSql) => Promise<T>): Promise<T> {
  return await sql.begin('isolation level read committed', async tx => {
    await tx`select set_config('statement_timeout','5s',true), set_config('lock_timeout','1s',true), set_config('transaction_timeout','8s',true)`;
    const [identity] = await tx<{ sameUser: boolean; member: boolean; elevated: boolean }[]>`
      select session_user=current_user as "sameUser", pg_has_role(current_user,'aisles_publisher','member') as member,
        (select rolsuper or rolbypassrls from pg_roles where rolname=current_user) as elevated
    `;
    if (identity?.sameUser !== true || identity.member !== true || identity.elevated !== false) {
      throw new Error('publication requires a restricted publisher session');
    }
    await tx`select set_config('aisles.client_id',${clientId},true)`;
    return work(tx);
  }) as T;
}

async function withSql<T>(connectionString: string, work: (sql: Sql) => Promise<T>): Promise<T> {
  const sql = postgres(connectionString, { max: 1, fetch_types: false, prepare: true, connect_timeout: 2, idle_timeout: 2 });
  try { return await work(sql); }
  finally { await sql.end({ timeout: 1 }); }
}

export async function readPublicationReview(
  connectionString: string,
  context: OperatorControlContext,
  reviewId: string,
): Promise<PublicationReviewEvidence> {
  return withSql(connectionString, sql => restrictedTransaction(sql, context.clientId, async tx => {
    const rows = await tx<{ evidence: unknown }[]>`select private.read_publication_review(
      ${context.clientId},${reviewId}::uuid,${context.userId}::uuid,${context.sessionId}::uuid
    ) as evidence`;
    if (rows.length !== 1 || new TextEncoder().encode(JSON.stringify(rows[0]?.evidence)).byteLength > 2_200_000) {
      throw new Error('publication review unavailable');
    }
    const evidence = parsePublicationReviewEvidence(rows[0]?.evidence, { clientId: context.clientId, reviewId });
    if (evidence === null) throw new Error('publication review invalid');
    return evidence;
  }));
}

export async function checkPublicationActor(
  connectionString: string,
  context: OperatorControlContext,
): Promise<OperatorControlContext> {
  return withSql(connectionString, sql => restrictedTransaction(sql, context.clientId, async tx => {
    let rows: { actor: unknown }[];
    try {
      rows = await tx<{ actor: unknown }[]>`select private.check_publication_actor(
        ${context.clientId},${context.userId}::uuid,${context.sessionId}::uuid
      ) as actor`;
    } catch (error) { throw publicationActorError(error); }
    return publicationActorFromRows(rows, context);
  }));
}
