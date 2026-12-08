// Real PostgreSQL acceptance. All identities, profiles and source data are synthetic.
// The parent harness owns the disposable database and server lifecycle.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';

export async function compileJobChecks({ admin, connect, connection, waitForLock, receipt }) {
 const password=randomUUID();
 const context = receipt.compilePreparationContext;
 assert.ok(context, 'compile preparation context is required');
 const role = `compile_worker_${randomUUID().replaceAll('-', '')}`;
 const intruderRole = `compile_unbound_${randomUUID().replaceAll('-', '')}`;
 const profileId = randomUUID(), cap = 3, digest = 'a'.repeat(64);
 const snapshot = { profileId, profileKey: 'reviewed-synthetic', profileVersion: 'v1', catalogSnapshotId: 'catalog-synthetic-1', providerRequestIdentity: 'provider-synthetic', providerRequestVersion: '1', timeoutMs: 100, permittedAttempts: 2, providerUnitCap: cap };
 const profileDigest = (await admin`select encode(sha256(convert_to(${admin.json(snapshot)}::jsonb::text,'UTF8')),'hex') as digest`)[0].digest;
 const check = (action) => receipt.checks.push({ action: `compile jobs: ${action}`, passed: true });
 receipt.compileJobNegativeControls = [];
 const as = async (person, name, args) => {
  const c = connect(connection);
  try {
   await c`begin`; await c`set local role authenticated`;
   await c`select set_config('request.jwt.claims',${JSON.stringify({ sub: person.user, session_id: person.session, role: 'authenticated' })},true)`;
   const rows = await c.unsafe(`select * from public.${name}(${args.map((_, i) => '$' + (i + 1)).join(',')})`, args);
   await c`commit`; return Array.from(rows);
  } catch (error) { await c`rollback`; throw error; }
  finally { await c.end({ timeout: 2 }); }
 };
 const urlFor = name => { const url = new URL(connection); url.username = name; url.password = password; return url.toString(); };
 const refused = (operation, code = '42501') => assert.rejects(operation, { code });
 const transactional = async operation => {
  await service`begin`;
  try { return await operation(); } finally { await service`rollback`; }
 };
 const mutation = async (signature, old, replacement, exercise, label) => {
  const [{ source }] = await admin`select pg_get_functiondef(${signature}::regprocedure) as source`;
  const broken = source.replace(old, replacement); assert.notEqual(broken, source, label);
  try {
   await admin.unsafe(broken);
   await assert.rejects(exercise, { name: 'AssertionError' }, `negative control missed ${label}`);
   receipt.compileJobNegativeControls.push({ guard: label, detected: true });
  } finally { await admin.unsafe(source); }
 };
 for (const name of [role, intruderRole]) {
  await admin.unsafe(`create role ${name} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`);
  await admin.unsafe(`grant aisles_compile to ${name}`);
 }
 const service = connect(urlFor(role)), intruder = connect(urlFor(intruderRole));
 try {
  await refused(as(context.operator, 'request_compile_job', [context.store, 'missing-profile', context.inputId]), '23514');
  await admin`insert into private.compile_profiles(profile_id,client_id,profile_key,profile_version,catalog_snapshot_id,provider_request_identity,provider_request_version,timeout_ms,permitted_attempts,provider_unit_cap,profile_digest)
   values(${profileId},${context.store},${snapshot.profileKey},${snapshot.profileVersion},${snapshot.catalogSnapshotId},${snapshot.providerRequestIdentity},${snapshot.providerRequestVersion},${snapshot.timeoutMs},${snapshot.permittedAttempts},${cap},${profileDigest})`;
  await admin`insert into private.compile_profile_heads(client_id,profile_id) values(${context.store},${profileId})`;
  await admin`insert into private.compile_service_bindings(connection_identity,role_oid,client_id,capability_reference) select rolname,oid,${context.store},'synthetic compiler capability' from pg_roles where rolname=${role}`;
  const request = key => as(context.operator, 'request_compile_job', [context.store, key, context.inputId]);
  const [job] = await request('compile-request');
  assert.equal(job.status, 'pending'); assert.equal(job.input_id, context.inputId); assert.ok(job.table_version);
  assert.deepEqual(await request('compile-request'), [job]);
  await refused(as(context.operator, 'request_compile_job', [context.store, 'compile-request', randomUUID()]), '22023');
  await refused(as(context.operator, 'read_compile_job', [randomUUID(), job.job_id]));
  assert.deepEqual(await as(context.principal, 'read_compile_job', [context.store, job.job_id]), [job]);
  check('profile required, request replay/conflict and wrong-store refusal');

  const call = (name, args, client = service) => client.unsafe(`select * from private.${name}(${args.map((_, i) => '$' + (i + 1)).join(',')})`, args).then(rows => Array.from(rows));
  const claim = (key = 'claim-1', target = job, client = service) => call('claim_compile_job', [target.job_id, key], client);
  await refused(claim('forged', job, intruder));
  await intruder`select set_config('request.jwt.claims',${JSON.stringify({ sub: context.operator.user, session_id: context.operator.session, role: role })},false)`;
  await intruder`set role aisles_compile`;
  await refused(claim('forged', job, intruder)); await intruder`reset role`;
  const impersonator = connect(connection);
  try { await impersonator.unsafe(`set role ${role}`); await refused(claim('forged', job, impersonator)); }
  finally { await impersonator.end({ timeout: 2 }); }
  const [claimed] = await claim(); assert.equal(Number(claimed.claim_version), 1);
  assert.deepEqual(await claim(), [claimed]); await refused(claim('competitor'), '40001');
  const load = () => call('load_compile_job', [job.job_id, claimed.claim_id]);
  const reserve = (key = 'call-1', units = 2, hash = digest) => call('reserve_compile_units', [job.job_id, claimed.claim_id, key, hash, units]);
  const fail = (key = 'failure-1', code = 'provider_refused') => call('fail_compile_job', [job.job_id, claimed.claim_id, key, code]);
  const [loaded] = await load();
  assert.equal(loaded.table_version, job.table_version); assert.deepEqual(loaded.profile_snapshot, snapshot);
  assert.equal(createHash('sha256').update(loaded.source_snapshot_json).digest('hex'), job.source_digest);
  assert.deepEqual(JSON.parse(loaded.source_snapshot_json), loaded.source_snapshot);
  assert.equal(createHash('sha256').update(loaded.profile_snapshot_json).digest('hex'), job.profile_digest);
  assert.deepEqual(JSON.parse(loaded.profile_snapshot_json), loaded.profile_snapshot);
  assert.equal(loaded.source_snapshot.sourceImportId, job.source_import_id);
  for (const table of ['compile_jobs', 'compile_job_claims', 'compile_job_reservations', 'compile_profiles', 'compile_profile_heads', 'compile_service_bindings']) {
   await refused(service.unsafe(`select * from private.${table}`)); await refused(service.unsafe(`delete from private.${table}`));
  }
  await refused(service`select private.compile_service_binding(${context.store})`);
  await refused(service`select * from public.request_compile_job(${context.store},'service-human',${context.inputId})`);
  check('real service LOGIN, exact source bytes, table identity, forged JWT/SET ROLE and direct grants');

  // The input was prepared by the principal, but this job belongs to its operator requester.
  await admin`update auth.sessions set not_after=clock_timestamp()-interval '1 second' where id=${context.principal.session}`;
  await load();
  await admin`update auth.sessions set not_after=null where id=${context.principal.session}`;
  const allOperations = [claim, load, () => reserve('not-charged'), fail];
  for (const change of ['session', 'membership', 'binding', 'role-oid', 'role-grant']) {
   if (change === 'session') await admin`update auth.sessions set not_after=clock_timestamp()-interval '1 second' where id=${context.operator.session}`;
   if (change === 'membership') await admin`delete from public.memberships where client_id=${context.store} and user_id=${context.operator.user}`;
   if (change === 'binding') await admin`update private.compile_service_bindings set client_id=(select id from public.clients where id<>${context.store} limit 1) where connection_identity=${role}`;
   if (change === 'role-oid') await admin`update private.compile_service_bindings set role_oid=0 where connection_identity=${role}`;
   if (change === 'role-grant') await admin.unsafe(`revoke aisles_compile from ${role}`);
   try {
    for (const op of allOperations) await refused(op());
    if (change === 'session') await mutation('private.compile_job_requester_current(private.compile_jobs)', /begin[\s\S]*end;?/, 'begin return; end', () => refused(load()), 'live requester session');
    if (change === 'role-oid') {
     const [oidControlJob]=await request('oid-control');
     await mutation('private.compile_service_binding(text)', 'and r.oid=b.role_oid', '', () => refused(transactional(()=>claim('oid-control',oidControlJob))), 'connection role OID');
    }
   }
   finally {
    await admin`update auth.sessions set not_after=null where id=${context.operator.session}`;
    await admin`insert into public.memberships(client_id,user_id,role) values(${context.store},${context.operator.user},'operator') on conflict do nothing`;
    await admin`update private.compile_service_bindings set client_id=${context.store},role_oid=(select oid from pg_roles where rolname=${role}) where connection_identity=${role}`;
    await admin.unsafe(`grant aisles_compile to ${role}`);
   }
  }
  check('current requester and service authority on every operation and replay');

  for (const change of ['evidence', 'profile']) {
   if (change === 'evidence') await admin`update private.copy_approval_submissions set state_version=state_version+1 where client_id=${context.store}`;
   else await admin`delete from private.compile_profile_heads where client_id=${context.store}`;
   try {
    for (const op of [claim, load, () => reserve('stale')]) await refused(op(), change === 'profile' ? '23514' : '40001');
    await transactional(async () => { assert.equal((await fail())[0].status, 'failed'); });
   } finally {
    if (change === 'evidence') await admin`update private.copy_approval_submissions set state_version=state_version-1 where client_id=${context.store}`;
    else await admin`insert into private.compile_profile_heads(client_id,profile_id) values(${context.store},${profileId})`;
   }
  }
  const [{ snapshot: originalInput }] = await admin`select snapshot from private.copy_compile_inputs where input_id=${context.inputId}`;
  await admin`update private.copy_compile_inputs set snapshot=jsonb_set(snapshot,'{sourceHash}','"broken"') where input_id=${context.inputId}`;
  try {
   await refused(load(), '40001'); await refused(request('corrupt'), '40001');
   await mutation('private.load_compile_job(uuid,uuid)', ' perform private.assert_compile_job_material(job);', '', () => refused(load(), '40001'), 'source snapshot digest and identity');
  } finally { await admin`update private.copy_compile_inputs set snapshot=${admin.json(originalInput)} where input_id=${context.inputId}`; }
  for (const change of ['missing-copy', 'missing-date', 'null-copy', 'empty-copy', 'unapproved-text']) {
   const malformed=structuredClone(originalInput);
   if(change==='missing-copy')delete malformed.copyVariants;
   if(change==='missing-date')delete malformed.asOf;
   if(change==='null-copy')malformed.copyVariants=null;
   if(change==='empty-copy')malformed.copyVariants=[];
   if(change==='unapproved-text')malformed.copyVariants[0].text='Unapproved synthetic copy';
   await admin`update private.copy_compile_inputs set snapshot=${admin.json(malformed)},digest=encode(sha256(convert_to(${admin.json(malformed)}::jsonb::text,'UTF8')),'hex') where input_id=${context.inputId}`;
   try {await refused(request(`malformed-${change}`),'40001');}
   finally {await admin`update private.copy_compile_inputs set snapshot=${admin.json(originalInput)},digest=${job.source_digest} where input_id=${context.inputId}`;}
  }
  check('stale evidence/profile, corrupt snapshot refused; authorized terminal failure remains available');

  // Every service call waits at the same serialization point and checks fresh state afterwards.
  for (const isolation of ['read committed', 'repeatable read']) {
   const blocker = connect(connection), caller = connect(urlFor(role));
   try {
    await blocker`begin`; await blocker`select private.lock_merchant_identity()`;
    await caller.unsafe(`begin isolation level ${isolation}`); await caller`select 1`;
    const [{ pid }] = await caller`select pg_backend_pid() as pid`;
    const pending = call('load_compile_job', [job.job_id, claimed.claim_id], caller).then(() => ({ ok: true }), error => ({ ok: false, code: error.code }));
    await waitForLock(pid);
    await admin`update auth.sessions set not_after=clock_timestamp()-interval '1 second' where id=${context.operator.session}`;
    await blocker`commit`;
    const result = await pending; assert.equal(result.ok, false); assert.ok(['42501', '40001'].includes(result.code)); await caller`rollback`;
   } finally { await blocker.end({ timeout: 2 }); await caller.end({ timeout: 2 }); await admin`update auth.sessions set not_after=null where id=${context.operator.session}`; }
  }
  // Time can expire during a material read even while membership/session rows are locked.
  const [{ source: materialSource }] = await admin`select pg_get_functiondef('private.current_copy_compile_material(text)'::regprocedure) as source`;
  try {
   await admin.unsafe(materialSource.replace('begin\n', 'begin\n perform pg_sleep(0.15);\n'));
   for (const [label, op] of [['request', () => request(`expiry-${randomUUID()}`)], ['claim', claim], ['load', load], ['reserve', () => reserve('expiry')]]) {
    await admin`update auth.sessions set not_after=clock_timestamp()+interval '100 milliseconds' where id=${context.operator.session}`;
    await refused(op()); await admin`update auth.sessions set not_after=null where id=${context.operator.session}`;
   }
  } finally { await admin.unsafe(materialSource); await admin`update auth.sessions set not_after=null where id=${context.operator.session}`; }
  check('READ COMMITTED and REPEATABLE READ waits, expiry during material read');

  const [first] = await reserve(); assert.equal(first.reserved_units, 2);
  await refused(reserve('call-1', 1), '22023'); await refused(reserve('call-1', 2, 'b'.repeat(64)), '22023');
  for (const [units, hash] of [[0, digest], [-1, digest], [null, digest], [1, null], [1, 'bad']]) await refused(reserve('invalid', units, hash), '22023');
  await refused(reserve('too-large', 2147483647), '23514');
  const [second] = await reserve('call-2', 1); assert.equal(second.reserved_units, 3);
  assert.deepEqual(await reserve(), [first]);
  await refused(reserve('over-cap', 1), '23514');
  // Each cap guard is proved independently, with the exact raw SQL rejection.
  for (const [signature, search, replacement, code, message, label] of [
   ['private.reserve_compile_units(uuid,uuid,text,text,integer)', 'if cap is null or p_units>cap-job.reserved_units then', 'if false then', '40001', 'compile ledger transition refused', 'ledger cap with function cap disabled'],
   ['private.guard_compile_job_ledger()', "or new.reserved_units>(new.profile_snapshot->>'providerUnitCap')::integer", '', '23514', 'compile provider cap exceeded', 'function cap with ledger cap disabled']
  ]) {
   const [{source}] = await admin`select pg_get_functiondef(${signature}::regprocedure) as source`;
   const broken=source.replace(search,replacement);assert.notEqual(broken,source);
   try {
    await admin.unsafe(broken);
    const result=await transactional(()=>reserve('over-cap-control',1)).then(()=>({ok:true}),error=>({ok:false,code:error.code,message:error.message}));
    assert.deepEqual(result,{ok:false,code,message});
    receipt.compileJobNegativeControls.push({guard:label,detected:true,code,message});
   } finally {await admin.unsafe(source);}
  }
  const [failed] = await fail(); assert.equal(failed.status, 'failed'); assert.deepEqual(await fail(), [failed]);
  await refused(fail('other'), '22023');
  for (const op of [claim, load, () => reserve('terminal', 1), () => reserve()]) await refused(op(), '40001');
  await mutation('private.load_compile_job(uuid,uuid)', "if job.status<>'held' then", 'if false then', () => refused(load(), '40001'), 'terminal load');
  check('reservation cap, invalid units, immutable cumulative replay and terminal refusal');

  for (const [table, change] of [['compile_profiles', "profile_key='changed'"], ['compile_jobs', "request_id='changed'"], ['compile_job_claims', "claim_request_id='changed'"], ['compile_job_reservations', 'units=1']]) {
   await refused(admin.unsafe(`update private.${table} set ${change}`)); await refused(admin.unsafe(`delete from private.${table}`));
  }
  check('profile, job identity, claims and reservation ledgers immutable');

  // Contended claims: identical delivery returns one claim; competing delivery loses.
  for (const duplicate of [true, false]) {
   const [racing] = await request(`race-${duplicate}`), a = connect(urlFor(role)), b = connect(urlFor(role));
   try {
    await a`begin`; const [won] = await claim('race-a', racing, a); const [{ pid }] = await b`select pg_backend_pid() as pid`;
    const pending = claim(duplicate ? 'race-a' : 'race-b', racing, b).then(rows => ({ ok: true, rows }), error => ({ ok: false, code: error.code }));
    await waitForLock(pid); await a`commit`; const result = await pending;
    if (duplicate) assert.deepEqual(result, { ok: true, rows: [won] }); else assert.deepEqual(result, { ok: false, code: '40001' });
   } finally { await a.end({ timeout: 2 }); await b.end({ timeout: 2 }); }
  }
  const [budgetJob] = await request('budget-race'), [budgetClaim] = await claim('budget', budgetJob);
  const a = connect(urlFor(role)), b = connect(urlFor(role));
  try {
   await a`begin`; await call('reserve_compile_units', [budgetJob.job_id, budgetClaim.claim_id, 'a', digest, 2], a);
   const [{ pid }] = await b`select pg_backend_pid() as pid`;
   const pending = call('reserve_compile_units', [budgetJob.job_id, budgetClaim.claim_id, 'b', digest, 2], b).then(() => ({ ok: true }), error => ({ ok: false, code: error.code }));
   await waitForLock(pid); await a`commit`; assert.deepEqual(await pending, { ok: false, code: '23514' });
  } finally { await a.end({ timeout: 2 }); await b.end({ timeout: 2 }); }
  // A terminal decision wins over a reservation that was already waiting.
  const finish = connect(urlFor(role)), late = connect(urlFor(role));
  try {
   await finish`begin`; await call('fail_compile_job',[budgetJob.job_id,budgetClaim.claim_id,'race-fail','provider_refused'],finish);
   const [{pid}] = await late`select pg_backend_pid() as pid`;
   const pending = call('reserve_compile_units',[budgetJob.job_id,budgetClaim.claim_id,'late',digest,1],late).then(()=>({ok:true}),error=>({ok:false,code:error.code}));
   await waitForLock(pid); await finish`commit`; assert.deepEqual(await pending,{ok:false,code:'40001'});
  } finally {await finish.end({timeout:2});await late.end({timeout:2});}
  check('contended duplicate/competing claims, atomic budget cap and terminal/reservation race');

  // The Workflow may lose a reply at any boundary. Only the first committed
  // begin grants a physical provider call; a replay never grants another one.
  const fresh = async () => {
   const [j] = await request(`workflow-${randomUUID()}`);
   const [c] = await claim(j.job_id, j);
   return { j, c };
  };
  const begin = (f, phase = 'copy', hash = digest, client = service) => call('begin_compile_provider_attempt', [f.j.job_id, f.c.claim_id, phase, hash], client);
  const finishAttempt = (f, attempt, response = '[]', client = service) => call('finish_compile_provider_attempt', [f.j.job_id, f.c.claim_id, attempt.attempt_id, digest, response], client);
  const completionArgs = f => [f.j.job_id, f.c.claim_id, f.j.table_version, digest, f.j.source_digest, f.j.profile_digest, `clients/${context.store}/drafts/${f.j.table_version}.json`];
  const complete = (f, client = service) => call('complete_compile_job', completionArgs(f), client);
  const result = f => call('read_compile_job_result', [f.j.job_id, f.c.claim_id]);
  const f = await fresh();
  const [attempt] = await begin(f);
  assert.equal(attempt.may_call, true); assert.equal(attempt.units, snapshot.permittedAttempts);
  assert.equal(attempt.reserved_units, 2); assert.equal(attempt.state, 'started');
  const replay = async () => { const [r] = await begin(f); assert.equal(r.may_call, false); assert.equal(r.attempt_id, attempt.attempt_id); assert.equal(r.response_json, null); };
  await replay();
  await mutation('private.begin_compile_provider_attempt(uuid,uuid,text,text)', 'saved.state,false,saved.response_json', 'saved.state,true,saved.response_json', replay, 'no second provider-call grant');
  await refused(begin(f, 'copy', 'b'.repeat(64)), '22023');
  for (const [phase, hash] of [[null, digest], ['unknown', digest], ['copy', null], ['copy', 'bad']]) await refused(begin(f, phase, hash), '22023');
  await refused(begin(f, 'scores'), '23514');
  await refused(complete(f), '40001');
  await mutation('private.complete_compile_job(uuid,uuid,text,text,text,text,text)', "if exists(select 1 from private.compile_job_provider_attempts a where a.job_id=p_job_id and a.state<>'succeeded') then", 'if false then', () => refused(transactional(() => complete(f)), '40001'), 'completion requires durable provider result');
  for (const response of [null, '{', ' '.repeat(1048577)]) await refused(finishAttempt(f, attempt, response), '22023');
  await refused(call('finish_compile_provider_attempt', [f.j.job_id, f.c.claim_id, randomUUID(), digest, '[]']));
  const [finished] = await finishAttempt(f, attempt);
  assert.equal(finished.state, 'succeeded'); assert.equal(finished.may_call, false);
  assert.equal(finished.response_digest, createHash('sha256').update('[]').digest('hex'));
  assert.deepEqual(await finishAttempt(f, attempt), [finished]);
  assert.deepEqual(await begin(f), [finished]);
  await refused(finishAttempt(f, attempt, '{}'), '22023');
  await mutation('private.finish_compile_provider_attempt(uuid,uuid,uuid,text,text)', 'if saved.response_json<>p_response_json or saved.response_digest<>digest then', 'if false then', () => refused(finishAttempt(f, attempt, '{}'), '22023'), 'immutable provider response');
  for (const index of [2, 3, 4, 5, 6]) {
   for (const value of [null, 'wrong']) {
    const args = completionArgs(f); args[index] = value;
    await refused(call('complete_compile_job', args), '22023');
   }
  }
  await mutation('private.complete_compile_job(uuid,uuid,text,text,text,text,text)', 'if p_artifact_key is distinct from expected_key then', 'if false then', () => {
   const args = completionArgs(f); args[6] = 'wrong';
   return refused(transactional(() => call('complete_compile_job', args)), '22023');
  }, 'exact owned artifact key');
  const [completed] = await complete(f);
  receipt.completedCompileContext = { jobId: f.j.job_id, completion: completed };
  assert.equal(completed.status, 'compiled'); assert.equal(completed.content_hash, digest);
  assert.deepEqual(await complete(f), [completed]);
  assert.equal((await result(f))[0].status, 'compiled');
  assert.equal((await as(context.operator, 'read_compile_job', [context.store, f.j.job_id]))[0].status, 'compiled');
  for (const op of [() => begin(f), () => finishAttempt(f, attempt), () => call('reserve_compile_units', [f.j.job_id, f.c.claim_id, 'after', digest, 1]), () => call('fail_compile_job', [f.j.job_id, f.c.claim_id, 'after', 'storage_failed'])]) await refused(op(), '40001');
  await admin`update private.copy_approval_submissions set state_version=state_version+1 where client_id=${context.store}`;
  try { assert.deepEqual(await complete(f), [completed]); assert.equal((await result(f))[0].status, 'compiled'); }
  finally { await admin`update private.copy_approval_submissions set state_version=state_version-1 where client_id=${context.store}`; }
  check('single provider grant, exact answer replay, bounds, completion identity and historical recovery');

  const active = await fresh(); const [activeAttempt] = await begin(active);
  const operations = [() => begin(active), () => finishAttempt(active, activeAttempt), () => complete(active), () => result(active), () => complete(f), () => result(f)];
  for (const change of ['session', 'membership', 'binding']) {
   if (change === 'session') await admin`update auth.sessions set not_after=clock_timestamp()-interval '1 second' where id=${context.operator.session}`;
   if (change === 'membership') await admin`delete from public.memberships where client_id=${context.store} and user_id=${context.operator.user}`;
   if (change === 'binding') await admin`update private.compile_service_bindings set role_oid=0 where connection_identity=${role}`;
   try { for (const op of operations) await refused(op()); }
   finally {
    await admin`update auth.sessions set not_after=null where id=${context.operator.session}`;
    await admin`insert into public.memberships(client_id,user_id,role) values(${context.store},${context.operator.user},'operator') on conflict do nothing`;
    await admin`update private.compile_service_bindings set role_oid=(select oid from pg_roles where rolname=${role}) where connection_identity=${role}`;
   }
  }
  await admin`update private.copy_approval_submissions set state_version=state_version+1 where client_id=${context.store}`;
  try { for (const op of operations.slice(0, 3)) await refused(op(), '40001'); }
  finally { await admin`update private.copy_approval_submissions set state_version=state_version-1 where client_id=${context.store}`; }
  for (const signature of ['load_compile_job(uuid,uuid)', 'begin_compile_provider_attempt(uuid,uuid,text,text)', 'finish_compile_provider_attempt(uuid,uuid,uuid,text,text)', 'complete_compile_job(uuid,uuid,text,text,text,text,text)', 'read_compile_job_result(uuid,uuid)']) {
   for (const name of ['anon', 'authenticated']) assert.equal((await admin`select has_function_privilege(${name},${'private.' + signature},'EXECUTE') as allowed`)[0].allowed, false);
  }
  const privileges = async () => assert.equal((await admin`select has_function_privilege('authenticated','private.load_compile_job(uuid,uuid)','EXECUTE') as allowed`)[0].allowed, false);
  try { await admin`grant execute on function private.load_compile_job(uuid,uuid) to public`; await assert.rejects(privileges, { name: 'AssertionError' }); receipt.compileJobNegativeControls.push({ guard: 'no recreated public execute grant', detected: true }); }
  finally { await admin`revoke execute on function private.load_compile_job(uuid,uuid) from public`; }
  for (const table of ['compile_job_provider_attempts', 'compile_job_completions']) {
   await refused(service.unsafe(`select * from private.${table}`));
   await refused(service.unsafe(`delete from private.${table}`));
   await refused(admin.unsafe(`delete from private.${table}`));
  }
  check('new operations recheck live authority/material and expose no table or public function grant');

  // Real overlapping transactions, not sequential promises disguised as races.
  const concurrent = await fresh(), firstCaller = connect(urlFor(role)), secondCaller = connect(urlFor(role));
  try {
   await firstCaller`begin`; const [winner] = await begin(concurrent, 'copy', digest, firstCaller);
   const [{ pid }] = await secondCaller`select pg_backend_pid() as pid`;
   const pending = begin(concurrent, 'copy', digest, secondCaller);
   await waitForLock(pid); await firstCaller`commit`;
   const [loser] = await pending; assert.equal(winner.may_call, true); assert.equal(loser.may_call, false); assert.equal(winner.attempt_id, loser.attempt_id);
   await finishAttempt(concurrent, winner);
  } finally { await firstCaller.end({ timeout: 2 }); await secondCaller.end({ timeout: 2 }); }
  for (const winner of ['complete', 'fail']) {
   const target = await fresh(), a = connect(urlFor(role)), b = connect(urlFor(role));
   const decide = (kind, client) => kind === 'complete' ? complete(target, client) : call('fail_compile_job', [target.j.job_id, target.c.claim_id, 'terminal-race', 'storage_failed'], client);
   try {
    await a`begin`; await decide(winner, a);
    const [{ pid }] = await b`select pg_backend_pid() as pid`;
    const pending = decide(winner === 'complete' ? 'fail' : 'complete', b).then(() => ({ ok: true }), error => ({ ok: false, code: error.code }));
    await waitForLock(pid); await a`commit`; assert.deepEqual(await pending, { ok: false, code: '40001' });
    assert.equal((await result(target))[0].status, winner === 'complete' ? 'compiled' : 'failed');
   } finally { await a.end({ timeout: 2 }); await b.end({ timeout: 2 }); }
  }
  check('contended begin grants once and completion/failure has one immutable winner');
  const [{oid:oldOid}] = await admin`select oid from pg_roles where rolname=${role}`;
  await service.end({timeout:2});
  await admin.unsafe(`drop owned by ${role}`); await admin.unsafe(`drop role ${role}`);
  await admin.unsafe(`create role ${role} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`);
  await admin.unsafe(`grant aisles_compile to ${role}`);
  const [{oid:newOid}] = await admin`select oid from pg_roles where rolname=${role}`;assert.notEqual(newOid,oldOid);
  const replacement=connect(urlFor(role));
  try {await refused(call('fail_compile_job',[job.job_id,claimed.claim_id,'failure-1','provider_refused'],replacement));}
  finally {await replacement.end({timeout:2});}
  check('drop and recreate of the LOGIN cannot inherit its old binding');
 } finally {
  await service.end({ timeout: 2 }); await intruder.end({ timeout: 2 });
  await admin`delete from private.compile_service_bindings where connection_identity=${role}`;
  for (const name of [role, intruderRole]) { await admin.unsafe(`drop owned by ${name}`); await admin.unsafe(`drop role ${name}`); }
 }
}
