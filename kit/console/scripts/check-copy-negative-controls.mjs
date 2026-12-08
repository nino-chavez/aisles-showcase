// Temporarily introduce one concrete defect per new test, require that test to fail,
// and restore the exact source bytes in finally. Never run alongside another writer.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const exec=promisify(execFile);
const sql='supabase/migrations/20261004013203_copy_approval_service.sql', http='src/lib/server/copy-approval.ts';
const originals=new Map(await Promise.all([sql,http].map(async p=>[p,await readFile(p,'utf8')])));
const cases=[
 [sql,'persists submission',"'by',p_submission.drafted_by::text","'by','forged'"],
 [sql,'enforces roles','m.role=any(p_roles)','true'],
 [sql,'rejects missing/forged','if not token=any(p_allowed) then','if false then'],
 [sql,'requires exact protected','if not found then raise exception \'trusted content validation required\'','if false then raise exception \'trusted content validation required\''],
 [sql,'preserves exact submission','if event_row.request_payload<>payload then','if false then'],
 [sql,'rejects without content',"v_row.state='rejected' or ",''],
 [sql,'accepts today inclusively',"if review_date < (clock_timestamp() at time zone 'UTC')::date then",'if false then'],
 [sql,'reads expiry',"when p_submission.review_by < (statement_timestamp() at time zone 'UTC')::date then",'when false then'],
 [sql,'invalidates changed context',"when c.context_version<>p_submission.approval_context_version then 'context_changed'", "when c.context_version<>p_submission.approval_context_version then null"],
 [sql,'lets Auth remove','approval_session_id uuid,','approval_session_id uuid references auth.sessions(id) on delete restrict,'],
 [http,'routes reads',"'Cache-Control': 'no-store'","'Cache-Control': 'public'"],
 [http,'passes the Core',"p_client_id: clientId, p_request_id: submit.requestId","p_client_id: submit.variant.clientId, p_request_id: submit.requestId"],
 [http,'passes the exact decision',"p_expected_version: decision!.expectedVersion","p_expected_version: 999"],
 [http,'refuses origin',"request.headers.get('origin') !== new URL(request.url).origin","false"],
 [http,'returns actionable',"if (message.includes('authority') || message.includes('not found')) return 403;","if (message.includes('authority') || message.includes('not found')) return 200;"],
 [http,'does not report success',"if (!Array.isArray(result.data) || result.data.length !== 1 || !CopyVariantSchema.safeParse(result.data[0]?.variant).success)","if (false)"]
];
const dir=await mkdtemp(join(tmpdir(),'aisles-copy-negative-'));const results=[];
try {
 for(const [file,test,from,to] of cases){
  const original=originals.get(file);assert.ok(original.includes(from),`Missing mutation anchor for ${test}`);
  await writeFile(file,original.replaceAll(from,to));
  const output=join(dir,'result.json');let exitCode=0;
  try {await exec('npx',['vitest','run',file===sql?'src/lib/server/db/copy-approval.spec.ts':'src/lib/server/copy-approval.spec.ts','-t',test,'--reporter=json',`--outputFile=${output}`],{timeout:60_000,maxBuffer:2_000_000});}
  catch(error){exitCode=error.code;}
  finally {await writeFile(file,original);}
  const report=JSON.parse(await readFile(output,'utf8'));
  assert.equal(exitCode,1,`${test}: mutation unexpectedly passed or test runner failed`);
  assert.equal(report.numFailedTests,1,`${test}: expected the selected assertion to fail, not a suite load error`);
  assert.equal(report.numTotalTests-report.numPendingTests,1);
  results.push({test,detected:true});
 }
} finally {for(const [file,source]of originals)await writeFile(file,source);await rm(dir,{recursive:true});}
console.log(JSON.stringify({passed:true,sourceHashes:Object.fromEntries([...originals].map(([file,source])=>[file,createHash('sha256').update(source).digest('hex')])),checks:results},null,2));
