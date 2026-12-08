import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';

// Only the parent-owned disposable database. These temporary authority changes
// test real Postgres serialization; they are restored before browser actions.
export async function verifyRefusalAuditAuthorityRaces({ connection, store, users }) {
 const url = new URL(connection);
 assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname) && url.port === '55481', 'audit races require the task-owned local database on 55481');
 const admin = postgres(connection, { max: 1, prepare: false });
 const actor = postgres(connection, { max: 1, prepare: false });
 const changer = postgres(connection, { max: 1, prepare: false });
 const outcomes = [];
 const probeUser = randomUUID();
 const probeSession = randomUUID();
 try {
  // Separate SQL-only operator probe. Changing the browser actor's membership
  // would fire irreversible identity-history side effects on that fixture.
  await admin`insert into auth.users(id) values(${probeUser})`;
  await admin`insert into auth.sessions(id,user_id,created_at) values(${probeSession},${probeUser},clock_timestamp())`;
  await admin`insert into public.memberships(user_id,client_id,role) values(${probeUser},${store},'operator')`;
  for (const kind of ['membership', 'session', 'merchant-verification']) {
   const user = kind === 'merchant-verification' ? users.merchant : probeUser;
   const [session] = await admin`select id,not_after from auth.sessions where user_id=${user} and (not_after is null or not_after>clock_timestamp()) order by created_at desc limit 1`;
   assert.ok(session?.id, 'race actor has a real current local Auth session');
   const [membership] = await admin`select * from public.memberships where client_id=${store} and user_id=${user}`;
   const [verification] = await admin`select * from private.merchant_membership_verifications where client_id=${store} and user_id=${user}`;
   const request = `audit-race-${randomUUID()}`;
   let actorResult;
   try {
    await changer.unsafe('begin');
    if (kind === 'membership') await changer`update public.memberships set role='principal' where client_id=${store} and user_id=${user}`;
    else if (kind === 'session') await changer`update auth.sessions set not_after=clock_timestamp()-interval '1 minute' where id=${session.id}`;
    else {
     assert.ok(verification?.verification_id);
     await changer`select private.lock_merchant_identity()`;
     await changer`delete from private.merchant_membership_verifications where client_id=${store} and user_id=${user}`;
    }
    await actor.unsafe('begin');
    await actor.unsafe('set local role authenticated');
    await actor`select set_config('request.jwt.claims',${JSON.stringify({sub:user,session_id:session.id,role:'authenticated'})},true)`;
    const [{pid}] = await actor`select pg_backend_pid() as pid`;
    let settled = false;
    actorResult = actor`select * from public.record_final_close_role_refusal(${store},${request})`.then(rows=>({rows}),error=>({error})).finally(()=>{settled=true});
    let blocked = false;
    const until = Date.now()+750;
    while (Date.now()<until && !settled) {
     const [activity] = await admin`select cardinality(pg_blocking_pids(${pid}))>0 as blocked`;
     if (activity.blocked) { blocked=true; break; }
     await new Promise(resolve=>setTimeout(resolve,20));
    }
    assert.equal(blocked,true,`${kind}: recorder must wait for in-flight authority change`);
    await changer.unsafe('commit');
    const result = await actorResult;
    assert.equal(result.error?.code,'42501',`${kind}: changed authority must refuse the receipt`);
    assert.match(result.error?.message ?? '',/nonprincipal operator authority required/);
    await actor.unsafe('rollback');
    assert.equal((await admin`select request_id from public.final_close_role_refusals where client_id=${store} and request_id=${request}`).length,0,`${kind}: no receipt for withdrawn authority`);
    outcomes.push({kind,blockedBeforeAuthorityRead:true,refusedAfterChange:true,noReceipt:true});
   } finally {
    await changer.unsafe('rollback').catch(()=>{});
    await actorResult?.catch(()=>{});
    await actor.unsafe('rollback').catch(()=>{});
    {
     if (kind==='membership') await admin`update public.memberships set role=${membership.role} where client_id=${store} and user_id=${user}`;
     else if (kind==='session') await admin`update auth.sessions set not_after=${session.not_after} where id=${session.id}`;
     else await admin`insert into private.merchant_membership_verifications ${admin(verification)}`;
    }
   }
  }
  return {scope:'local real Postgres; separate SQL-only operator probe and current synthetic merchant fixture; browser operator identity untouched',outcomes};
 } finally {
  try {
   await admin`delete from public.memberships where client_id=${store} and user_id=${probeUser}`;
   await admin`delete from auth.sessions where user_id=${probeUser}`;
   await admin`delete from private.agency_account_history where user_id=${probeUser}`;
   await admin`delete from auth.users where id=${probeUser}`;
  } finally {await Promise.all([admin.end({timeout:2}),actor.end({timeout:2}),changer.end({timeout:2})]);}
 }
}

/** SQL transaction admission, including the directly callable safe reader. */
export async function verifyConsoleRefusalAuditAuthorityRaces({connection,store,users}) {
 const url=new URL(connection);assert.equal(url.port,'55481');assert.ok(['127.0.0.1','localhost'].includes(url.hostname));
 const admin=postgres(connection,{max:1,prepare:false,onnotice:()=>{}}),actor=postgres(connection,{max:1,prepare:false,onnotice:()=>{}}),changer=postgres(connection,{max:1,prepare:false,onnotice:()=>{}});
 const probeUser=randomUUID(),probeSession=randomUUID(),events=[],outcomes=[];
 async function blocked(pid,work,label){let settled=false;void work.finally(()=>{settled=true;});const until=Date.now()+750;while(Date.now()<until&&!settled){const [r]=await admin`select cardinality(pg_blocking_pids(${pid}))>0 as blocked`;if(r.blocked)return;await new Promise(r=>setTimeout(r,20));}assert.fail(`${label}: expected authority lock contention`);}
 async function startActor(mode,user,session){await actor.unsafe('begin');await actor.unsafe(`set local role ${mode==='writer'?'service_role':'authenticated'}`);await actor`select set_config('request.jwt.claims',${JSON.stringify({sub:user,session_id:session,role:'authenticated'})},true)`;return (await actor`select pg_backend_pid() as pid`)[0].pid;}
 const call=(mode,user,session,event)=>mode==='reader'?actor`select * from public.read_console_refusal_activity(${store},50)`:actor`select public.record_console_refusal_audit(${event}::uuid,${user}::uuid,${session}::uuid,${store},${store},'controls_request','invalid_request')`;
 try {
  await admin`insert into auth.users(id) values(${probeUser})`;await admin`insert into auth.sessions(id,user_id,created_at) values(${probeSession},${probeUser},clock_timestamp())`;await admin`insert into public.memberships(user_id,client_id,role) values(${probeUser},${store},'operator')`;
  for(const mode of ['reader','writer'])for(const kind of ['membership','session','merchant-verification'])for(const order of ['withdrawal-first','audit-first']) {
   const user=kind==='merchant-verification'?users.merchant:probeUser;const [session]=await admin`select id,not_after from auth.sessions where user_id=${user} and (not_after is null or not_after>clock_timestamp()) order by created_at desc limit 1`;
   assert.ok(session?.id);const [membership]=await admin`select * from public.memberships where client_id=${store} and user_id=${user}`;const [binding]=await admin`select * from private.merchant_membership_verifications where client_id=${store} and user_id=${user}`;
   const event=randomUUID();events.push(event);let pending;
   const change=async()=>{if(kind==='membership')return changer`delete from public.memberships where client_id=${store} and user_id=${user}`;if(kind==='session')return changer`update auth.sessions set not_after=clock_timestamp()-interval '1 minute' where id=${session.id}`;await changer`select private.lock_merchant_identity()`;return changer`delete from private.merchant_membership_verifications where client_id=${store} and user_id=${user}`;};
   try {
    if(order==='withdrawal-first') {
     await changer.unsafe('begin');await change();const pid=await startActor(mode,user,session.id);pending=call(mode,user,session.id,event).then(rows=>({rows}),error=>({error}));await blocked(pid,pending,`${mode}/${kind}`);await changer.unsafe('commit');const result=await pending;
     if(mode==='reader'||kind==='session')assert.equal(result.error?.code,'42501');else{assert.equal(result.error,undefined);await actor.unsafe('commit');const [row]=await admin`select activity_client_id from public.console_refusal_audit where event_id=${event}`;assert.equal(row.activity_client_id,null);}
     await actor.unsafe('rollback');
    }else{
     await startActor(mode,user,session.id);await call(mode,user,session.id,event);await changer.unsafe('begin');const [{pid}]=await changer`select pg_backend_pid() as pid`;pending=change().then(rows=>({rows}),error=>({error}));await blocked(pid,pending,`${mode}/${kind}`);await actor.unsafe('commit');const result=await pending;assert.equal(result.error,undefined);await changer.unsafe('commit');
     await startActor('reader',user,session.id);const later=await call('reader',user,session.id,event).then(()=>null,error=>error);assert.equal(later?.code,'42501');await actor.unsafe('rollback');
    }
    outcomes.push({mode,kind,order,lockContentionObserved:true,withdrawalEffective:true,expiredSessionRejectsWriter:mode==='writer'&&kind==='session'&&order==='withdrawal-first',lateDeniedReader:order==='audit-first'});
   }finally{await changer.unsafe('rollback').catch(()=>{});await actor.unsafe('rollback').catch(()=>{});await pending?.catch(()=>{});if(kind==='membership')await admin`insert into public.memberships ${admin(membership)} on conflict do nothing`;else if(kind==='session')await admin`update auth.sessions set not_after=${session.not_after} where id=${session.id}`;else await admin`insert into private.merchant_membership_verifications ${admin(binding)} on conflict do nothing`;}
  }
  return {scope:'local real Postgres SQL transactions; separate operator probe and verified synthetic merchant; no HTTP provenance claimed for SQL-only probes',outcomes};
 }finally{
  await actor.unsafe('rollback').catch(()=>{});await changer.unsafe('rollback').catch(()=>{});await admin`delete from public.console_refusal_audit where event_id=any(${events}::uuid[])`;await admin`delete from public.memberships where user_id=${probeUser}`;await admin`delete from auth.sessions where user_id=${probeUser}`;await admin`delete from private.agency_account_history where user_id=${probeUser}`;await admin`delete from auth.users where id=${probeUser}`;await Promise.all([admin.end({timeout:2}),actor.end({timeout:2}),changer.end({timeout:2})]);
 }
}
