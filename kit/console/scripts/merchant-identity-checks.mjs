// Real PostgreSQL checks, called only by the disposable-database owner.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function merchantIdentityChecks({ admin, connect, connection, waitForLock, receipt }) {
  async function as(client, person, isolation = 'read committed') {
    await client.unsafe(`begin isolation level ${isolation}`);
    await client`set local role authenticated`;
    await client`select set_config('request.jwt.claims',${JSON.stringify({sub:person.user,session_id:person.session,role:'authenticated'})},true)`;
  }
  async function call(person, sql, args) {
    const client = connect(connection);
    try { await as(client,person); const rows = await client.unsafe(sql,args); await client`commit`; return rows; }
    finally { await client.end({timeout:2}); }
  }
  async function fixture(bootstrap = true) {
    const store = randomUUID();
    const people = Object.fromEntries(['principal','support','merchant','target'].map(name=>[name,{user:randomUUID(),session:randomUUID()}]));
    for (const person of Object.values(people)) {
      await admin`insert into auth.users(id) values (${person.user})`;
      await admin`insert into auth.sessions(id,user_id) values (${person.session},${person.user})`;
      await admin`insert into private.merchant_people(person_id,affiliation_status,source_reference) values (${person.user},'independent','synthetic identity')`;
      await admin`insert into private.merchant_person_accounts(user_id,person_id,source_reference) values (${person.user},${person.user},'synthetic account')`;
    }
    await admin`insert into public.clients(id,name) values (${store},'Synthetic identity store')`;
    await admin`insert into public.memberships(client_id,user_id,role) values (${store},${people.principal.user},'principal')`;
    await admin`insert into private.support_verifier_capabilities(user_id,source_reference) values (${people.support.user},'synthetic support assignment')`;
    const [first] = await call(people.support,'select * from public.record_support_merchant_verification($1,$2,$3,$4)',[store,people.merchant.user,'synthetic onboarding','verify-first']);
    const [target] = await call(people.support,'select * from public.record_support_merchant_verification($1,$2,$3,$4)',[store,people.target.user,'synthetic onboarding','verify-target']);
    if (bootstrap) await call(people.principal,'select * from public.bootstrap_verified_merchant($1,$2,null,$3)',[store,people.merchant.user,'bootstrap']);
    return {store,...people,first,targetVerification:target};
  }
  async function withdrawalRace(action,isolation='read committed') {
    const f=await fixture(action!=='bootstrap');
    let authorization;
    if(action==='grant' || action==='grant-issuer') [authorization]=await call(f.merchant,'select * from public.record_membership_merchant_authorization($1,$2,$3)',[f.store,f.target.user,'approve']);
    const withdrawal=connect(connection), caller=connect(connection);
    const verification=action==='grant'?f.targetVerification:f.first;
    let pending,waitObserved=false,result;
    try {
      await as(withdrawal,f.support);
      await withdrawal`select * from public.withdraw_support_merchant_verification(${verification.verification_id},'synthetic withdrawal','withdraw')`;
      await as(caller,['grant','grant-issuer','bootstrap'].includes(action)?f.principal:f.merchant,isolation);
      const [{pid}]=await caller`select pg_backend_pid() as pid`;
      // Establish the snapshot before the withdrawal commits, including REPEATABLE READ.
      await caller`select count(*) from public.memberships`;
      const query=action==='bootstrap'
        ? caller`select * from public.bootstrap_verified_merchant(${f.store},${f.merchant.user},null,'race-bootstrap')`
        : action.startsWith('grant')
          ? caller`select * from public.provision_membership(${f.store},${f.target.user},null,'merchant','race-grant',${authorization.authorization_id})`
          : action==='authorization'
            ? caller`select * from public.record_membership_merchant_authorization(${f.store},${f.target.user},'race-approval')`
            : caller`select * from public.record_operator_control_approval(${f.store},'race-control','program',null,'off')`;
      pending=query.then(()=>({ok:true}),error=>({ok:false,code:error.code}));
      try { await waitForLock(pid); waitObserved=true; } catch { /* failure is asserted after releasing the blocker */ }
      await withdrawal`commit`;
      result=await pending;
      await caller`rollback`;
    } finally {
      await withdrawal.end({timeout:2}); await caller.end({timeout:2});
    }
    return {action,isolation,waitObserved,result};
  }
  function verifyRace(r) {
    assert.equal(r.waitObserved,true,'Withdrawal and the protected write must actually contend.');
    assert.equal(r.result.ok,false,'Withdrawal lost to a later authority-dependent write.');
    assert.ok(['42501','40001'].includes(r.result.code));
  }
  for(const isolation of ['read committed','repeatable read']) for(const action of ['bootstrap','grant','grant-issuer','authorization','control']) {
    const r=await withdrawalRace(action,isolation); verifyRace(r); receipt.checks.push(r);
  }
  // A successful concurrent retry must return the one immutable receipt.
  const f=await fixture(false), a=connect(connection), b=connect(connection);
  try {
    await as(a,f.principal); await as(b,f.principal);
    const [first]=await a`select * from public.bootstrap_verified_merchant(${f.store},${f.merchant.user},null,'same-bootstrap')`;
    const [{pid}]=await b`select pg_backend_pid() as pid`;
    const pending=b`select * from public.bootstrap_verified_merchant(${f.store},${f.merchant.user},null,'same-bootstrap')`.then(rows=>rows[0]);
    await waitForLock(pid); await a`commit`; const second=await pending; await b`commit`;
    assert.equal(first.receipt_id,second.receipt_id);
    receipt.checks.push({action:'bootstrap duplicate',sameReceipt:true});
  } finally {await a.end({timeout:2}); await b.end({timeout:2});}
  // Deliberately remove serialization in the disposable DB. The very same race gate
  // must reject the successful stale grant, then pass after restoring the function.
  const [{source}]=await admin`select pg_get_functiondef('private.provision_membership(text,uuid,text,text,text,uuid)'::regprocedure) as source`;
  const lock='  perform private.lock_merchant_identity();\n';
  assert.ok(source.includes(lock));
  try {
    await admin.unsafe(source.replace(lock,''));
    const broken=await withdrawalRace('grant');
    assert.throws(()=>verifyRace(broken),{name:'AssertionError'});
    assert.equal(broken.result.ok,true,'Negative control must expose a successful stale grant.');
    receipt.identityRaceNegativeControl={detected:true,broken};
  } finally {await admin.unsafe(source);}
  const restored=await withdrawalRace('grant'); verifyRace(restored); receipt.identityRaceRestored=restored;
}
