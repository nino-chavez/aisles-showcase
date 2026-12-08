import type { Sql } from 'postgres';
import { z } from 'zod';
import { FinalCloseEvidenceSchema, type FinalCloseEvidence } from '../contracts/final-report-review.js';

const ExpectedSchema = z.object({
  clientId: z.string().min(1).max(128), runId: z.string().min(1).max(128),
  reportId: z.string().uuid(), reviewId: z.string().uuid(), principalUserId: z.string().uuid(),
}).strict();
export type FinalCloseStoreExpected = z.infer<typeof ExpectedSchema>;

/** Reload only after the DO has excluded concurrent report admissions. */
export async function reloadFinalCloseEvidence(sql: Sql, expectedInput: FinalCloseStoreExpected): Promise<FinalCloseEvidence> {
  const expected = ExpectedSchema.parse(expectedInput);
  return sql.begin('isolation level repeatable read read only', async tx => {
    await tx`select set_config('statement_timeout','5s',true), set_config('lock_timeout','1s',true), set_config('transaction_timeout','8s',true)`;
    const [identity] = await tx<{ sameUser: boolean; member: boolean; elevated: boolean }[]>`
      select session_user=current_user as "sameUser", pg_has_role(current_user,'aisles_reporter','member') as member,
        (select rolsuper or rolbypassrls from pg_roles where rolname=current_user) as elevated
    `;
    if (identity?.sameUser !== true || identity.member !== true || identity.elevated !== false) {
      throw new Error('final close requires a restricted reporter session');
    }
    await tx`select set_config('aisles.client_id',${expected.clientId},true)`;
    const rows = await tx`select * from private.reload_final_close_evidence(
      ${expected.clientId},${expected.runId},${expected.reportId}::uuid,${expected.reviewId}::uuid,${expected.principalUserId}::uuid
    )`;
    if (rows.length !== 1 || new TextEncoder().encode(JSON.stringify(rows)).byteLength > 2_200_000) {
      throw new Error('final close evidence is incomplete or oversized');
    }
    const evidence = FinalCloseEvidenceSchema.parse(rows[0]);
    if (evidence.review.client_id !== expected.clientId || evidence.review.run_id !== expected.runId
      || evidence.review.report_id !== expected.reportId || evidence.review.review_id !== expected.reviewId
      || evidence.review.principal_user_id !== expected.principalUserId) {
      throw new Error('final close evidence does not match its durable claim');
    }
    return evidence;
  });
}
