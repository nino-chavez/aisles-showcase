// Optional real PostgreSQL proof for the Core launch join reader. Synthetic rows
// and login roles belong to the parent's disposable database only.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { tsImport } from 'tsx/esm/api';
import { programLaunchJourneyChecks } from './program-launch-journey-checks.mjs';

export async function launchReporterChecks({ admin, connect, connection, receipt }) {
 const root = process.env.AISLES_LAUNCH_EVIDENCE_CORE_ROOT;
 if (!root) { receipt.launchReporter = { status: 'skipped', reason: 'Core source root not supplied' }; return; }
 assert.ok(isAbsolute(root), 'The explicitly tested Core source root must be absolute.');
 const source = resolve(root, 'src/analysis/read-source.ts');
 const { readJoinProof } = await tsImport(source, import.meta.url);
 const suffix = randomUUID().replaceAll('-', '');
 const roles = [`launch_reporter_${suffix}`, `launch_wrong_${suffix}`, `launch_bypass_${suffix}`];
 const password = randomUUID(); const stores = [randomUUID(), randomUUID()];
 const opened = [];
 const open = role => { const url = new URL(connection); url.username = role; url.password = password; const sql = connect(url.toString()); opened.push(sql); return sql; };
 const created = [];
 try {
  for (const role of roles) {
   await admin.unsafe(`create role ${role} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`); created.push(role);
  }
  await admin.unsafe(`grant aisles_reporter to ${roles[0]}, ${roles[2]}`);
  await admin.unsafe(`alter role ${roles[2]} bypassrls`);
  await admin`insert into public.clients(id,name) values(${stores[0]},'Synthetic token source'),(${stores[1]},'Synthetic cart source')`;
  for (const [index, store] of stores.entries()) {
   await admin`insert into measurement.outcomes(client_id,order_ref,joined_by,placed_at,value,currency,status,matures_at,source,expires_at)
    values(${store},'synthetic-order',${index === 0 ? 'token' : 'cartKey'},clock_timestamp(),1,'USD','pending',clock_timestamp(),'webhook',clock_timestamp()+interval '1 day')`;
  }
  const reader = open(roles[0]);
  assert.deepEqual(await readJoinProof(reader, stores[0]), { token: true, cartKey: false });
  assert.deepEqual(await readJoinProof(reader, stores[1]), { token: false, cartKey: true });
  assert.deepEqual(await readJoinProof(reader, randomUUID()), { token: false, cartKey: false });
  await assert.rejects(readJoinProof(open(roles[1]), stores[0]), { code: '42501' });
  for (const sql of [admin, open(roles[2])]) {
   await assert.rejects(readJoinProof(sql, stores[0]), /reporter identity is not a restricted RLS reader/);
  }
  await reader.unsafe('set role aisles_reporter');
  try { await assert.rejects(readJoinProof(reader, stores[0]), /reporter identity is not a restricted RLS reader/); }
  finally { await reader.unsafe('reset role'); }
  // Prove actual RLS without relying on the application's WHERE predicate.
  const visible = () => reader.begin('read only', async tx => {
   await tx`select set_config('aisles.client_id',${stores[0]},true)`;
   return (await tx`select client_id from measurement.outcomes`).map(row => row.client_id);
  });
  assert.deepEqual(await visible(), [stores[0]]);
  await assert.rejects(reader.begin('read only', async tx => {
   await tx`select set_config('aisles.client_id',${stores[0]},true)`;
   await tx`delete from measurement.outcomes where client_id=${stores[0]}`;
  }));
  // The cross-store assertion must fail when the policy is deliberately broken.
  try {
   await admin.unsafe('alter policy outcomes_select_reporter_client on measurement.outcomes using (true)');
   await assert.rejects(async () => assert.deepEqual(await visible(), [stores[0]]), { name: 'AssertionError' });
  } finally {
   await admin.unsafe("alter policy outcomes_select_reporter_client on measurement.outcomes using (client_id = current_setting('aisles.client_id', true))");
  }
  assert.deepEqual(await visible(), [stores[0]]);
  const reporterUrl = new URL(connection); reporterUrl.username = roles[0]; reporterUrl.password = password;
  await programLaunchJourneyChecks({ admin, connect, connection, reporterConnection: reporterUrl.toString(), coreRoot: root, store: stores[0], receipt });
  receipt.launchReporter = { status: 'passed', source, sourceSha256: createHash('sha256').update(await readFile(source)).digest('hex'), restrictedRole: true, wrongRoleRefused: true, changedRoleRefused: true, adminRefused: true, bypassRlsRefused: true, emptyIsNotProof: true, storeIsolation: true, brokenPolicyDetected: true, restoredPolicyPassed: true, evidence: 'synthetic data through real local PostgreSQL; no hosted binding' };
 } finally {
  for (const sql of opened) await sql.end({ timeout: 2 });
  for (const role of created.reverse()) { await admin.unsafe(`drop owned by ${role}`); await admin.unsafe(`drop role ${role}`); }
 }
}
