import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

/** Synthetic cases inside the parent-owned disposable PostgreSQL acceptance database. */
export async function finalReportReviewChecks({admin,connect,connection,waitForLock,receipt}) {
 const store=randomUUID(),user=randomUUID(),session=randomUUID(),other=randomUUID(),otherSession=randomUUID(),report=randomUUID(),run='synthetic-final-run';
 await admin`insert into auth.users(id) values(${user}),(${other})`;
 await admin`insert into auth.sessions(id,user_id) values(${session},${user}),(${otherSession},${other})`;
 await admin`insert into public.clients(id,name) values(${store},'Synthetic final report store')`;
 await admin`insert into public.memberships(client_id,user_id,role) values(${store},${user},'principal'),(${store},${other},'principal')`;
 await admin`insert into public.read_reports(id,client_id,run_id,kind,as_of,status,config_version,planned_reports,core_version,report,computed_at,computed_by)
 values(${report},${store},${run},'read','2026-01-12T00:00:00Z','read','synthetic',1,'synthetic',${admin.json({reason:'synthetic no-estimate SQL fixture'})},'2026-01-12T00:00:00Z','synthetic')`;
 const begin=async(c,actor=user,sessionId=session,isolation='read committed')=>{
  await c.unsafe(`begin isolation level ${isolation}`);await c`set local role authenticated`;
  await c`select set_config('request.jwt.claims',${JSON.stringify({sub:actor,session_id:sessionId,role:'authenticated'})},true)`;
 };
 const call=async(name,args,actor=user,sessionId=session)=>{
  const c=connect(connection);try{await begin(c,actor,sessionId);const rows=await c.unsafe(`select * from public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')})`,args);await c`commit`;return Array.from(rows);}
  catch(error){await c`rollback`;throw error;}finally{await c.end({timeout:2});}
 };
 const [view]=await call('read_my_final_report_reviews',[store,report]);
 const args=[store,report,'concurrent-review',view.report_digest,'reviewed-entire-final-report'];
 const results=await Promise.all([call('review_final_report',args),call('review_final_report',args)]);
 assert.deepEqual(results[0],results[1]); const reviewed=results[0][0];
 const [{count}]=await admin`select count(*)::int count from private.final_report_reviews where client_id=${store}`;assert.equal(count,1);
 const loadArgs=[store,run,report,reviewed.review_id];
 const [evidence]=await call('load_final_close_evidence',loadArgs);assert.equal(evidence.review.review_id,reviewed.review_id);assert.equal(evidence.reports.length,1);
 await assert.rejects(call('load_final_close_evidence',loadArgs,other,otherSession),{code:'42501'});
 const renewed=randomUUID();await admin`insert into auth.sessions(id,user_id) values(${renewed},${user})`;
 assert.deepEqual(await call('review_final_report',args,user,renewed),results[0]);
 const [changedSession]=await call('load_final_close_evidence',loadArgs,user,renewed);assert.equal(changedSession.review.principal_session_id,session);
 await assert.rejects(call('review_final_report',[...args.slice(0,3),'0'.repeat(64),args[4]]),{code:'40001'});
 const lateExpiry=async(isolation)=>{
  const blocker=connect(connection),caller=connect(connection);
  try {
   await admin`update auth.sessions set not_after=clock_timestamp()+interval '600 milliseconds' where id=${session}`;
   await blocker`begin`;await blocker`select id from public.read_reports where id=${report} for update`;
   await begin(caller,user,session,isolation);const [{pid}]=await caller`select pg_backend_pid() pid`;
   const pending=caller`select * from public.load_final_close_evidence(${store},${run},${report},${reviewed.review_id})`.then(()=>({ok:true}),error=>({ok:false,code:error.code}));
   await waitForLock(pid);await admin`select pg_sleep(greatest(0,extract(epoch from (not_after-clock_timestamp())))+0.05) from auth.sessions where id=${session}`;
   await blocker`commit`;return {isolation,waitObserved:true,...await pending};
  }finally{await blocker`rollback`;await caller`rollback`;await blocker.end({timeout:2});await caller.end({timeout:2});await admin`update auth.sessions set not_after=null where id=${session}`;}
 };
 const checked=[];
 for(const isolation of ['read committed','repeatable read']){const result=await lateExpiry(isolation);assert.equal(result.ok,false);assert.equal(result.code,'42501');checked.push(result);}
 const [{source}]=await admin`select pg_get_functiondef('private.load_final_close_evidence(text,text,uuid,uuid)'::regprocedure) source`;
 const guard="perform private.copy_approval_actor(p_client_id,array['principal']);";
 assert.equal(source.split(guard).length-1,1);
 let negative;
 try{await admin.unsafe(source.replace(guard,''));negative=await lateExpiry('read committed');assert.equal(negative.ok,true,'Removed final authority guard must expose the stale-session defect');}
 finally{await admin.unsafe(source);}
 const restored=await lateExpiry('read committed');assert.equal(restored.ok,false);
 receipt.finalReportReview={concurrentDuplicates:1,currentPrincipalBound:true,renewedSessionKeepsOriginalAudit:true,lateExpiry:checked,negativeControl:negative,restored,passed:true};
}
