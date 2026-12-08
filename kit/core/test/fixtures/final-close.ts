import { computeRead } from '../../src/analysis/read.js';
import type { ProgramRun } from '../../src/contracts/program-run.js';
import type { FinalCloseEvidence } from '../../src/contracts/final-report-review.js';

export async function finalCloseFixture(clientId = `synthetic-${crypto.randomUUID()}`) {
 const userId=crypto.randomUUID(),reportId=crypto.randomUUID(),reviewId=crypto.randomUUID();
 const run:ProgramRun={clientId,runId:'run',checkId:'check',holdoutShare:0.5,conversionWindowDays:1,refundWindowDays:2,startedAt:'2026-01-01',horizon:'2026-01-10',plannedReports:2,launchedBy:userId,status:'running',endedAt:null};
 const asOf='2026-01-12T00:00:00.000Z';
 const report=computeRead({asOf,config:{holdoutShare:0.5,conversionWindowDays:1,refundWindowDays:2,horizon:run.horizon},currency:'USD',plannedReports:2,visitors:[],orders:[]});
 const row={id:reportId,client_id:clientId,run_id:run.runId,kind:'read' as const,as_of:asOf,status:report.status,config_version:'config',planned_reports:2,core_version:'test',report,computed_at:asOf,computed_by:'reporter'};
 const serialization=JSON.stringify(row);
 const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(serialization)))].map(byte=>byte.toString(16).padStart(2,'0')).join('');
 const evidence:FinalCloseEvidence={review:{review_id:reviewId,client_id:clientId,report_id:reportId,run_id:run.runId,report_digest:digest,report_serialization:serialization,principal_user_id:userId,principal_session_id:crypto.randomUUID(),request_id:'review-request',attestation:'reviewed-entire-final-report',reviewed_at:asOf},reports:[row]};
 const principal={clientId,userId,sessionId:crypto.randomUUID(),role:'principal' as const};
 const command={action:'finalClose' as const,requestId:'close-request',expectedSnapshotId:crypto.randomUUID(),runId:run.runId,reportId,reviewId,evidence};
 return {clientId,userId,runId:run.runId,run,row,evidence,principal,command,now:asOf};
}
