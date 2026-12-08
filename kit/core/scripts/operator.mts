// Read-only operator inspection through the private service binding and local Cloudflare login.
// Mutations below are retained for migration reference but refused before opening remote bindings.
// Use the verified Console control route for supported writes.
//
//   npx tsx scripts/operator.mts pointer <clientId>
//   npx tsx scripts/operator.mts spend <clientId>
//   npx tsx scripts/operator.mts history <clientId> [limit]
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getPlatformProxy } from 'wrangler';
import postgres from 'postgres';

import { LayoutTableSchema } from '../src/contracts/layout-table-and-pointer.js';
import { ApprovedCopySetSchema } from '../src/contracts/copy-variant-and-approved-asset.js';
import { PageManifestSchema } from '../src/contracts/page-manifest.js';
import { draftKey } from '../src/store/draft-store.js';
import { readJoinProof } from '../src/analysis/read-source.js';
import { PreviewIndexSchema, previewPrefix } from '../src/contracts/preview.js';
import { SampleSizeCheckSchema } from '../src/contracts/program-run.js';

// Keep stdout to the one JSON result, so other tools (the storefront's release suite) can parse it.
process.env.WRANGLER_LOG ??= 'error';

type Operator = {
  readPointer(clientId: string): Promise<unknown>;
  spend(clientId: string): Promise<unknown>;
  history(clientId: string, limit: number): Promise<unknown>;
  publish(clientId: string, tableVersion: string, actor: string): Promise<unknown>;
  rollback(clientId: string, tableVersion: string, actor: string): Promise<unknown>;
  setProgram(clientId: string, program: 'on' | 'off', actor: string): Promise<unknown>;
  setZone(clientId: string, zoneId: string, state: 'off' | 'current', actor: string): Promise<unknown>;
  uploadInputs(clientId: string, manifestBody: string, copySetBody: string): Promise<unknown>;
  storeCheck(clientId: string, check: unknown): Promise<unknown>;
  launch(clientId: string, input: { checkId: string; runId: string; conversionWindowDays: number; refundWindowDays: number; actor: string; joins: { token: boolean; cartKey: boolean } }): Promise<unknown>;
  stop(clientId: string, actor: string): Promise<unknown>;
  markRead(clientId: string, runId: string, actor: string): Promise<unknown>;
};
type Env = { OPERATOR: Operator; EDGE_R2: { put(key: string, body: string, options?: object): Promise<unknown> } };

const [command, ...args] = process.argv.slice(2);
if (!command) throw new Error('usage: operator.mts <command> <clientId> ...');
const [clientId, ...rest] = args;
if (command !== 'upload-inputs' && !clientId) throw new Error('usage: operator.mts <command> <clientId> ...');
const legacyWrites = new Set([
  'upload-draft', 'upload-preview', 'upload-inputs', 'publish', 'rollback', 'program',
  'zone', 'check', 'launch', 'stop', 'mark-read', 'stop-zone-test',
]);
if (legacyWrites.has(command)) {
  throw new Error(`unsupported legacy write "${command}": verified console control is required`);
}

// AISLES_EDGE_SERVICE points the binding at another edge Worker, such as the release suite's aisles-edge-degraded.
const baseConfig = new URL('./operator.wrangler.jsonc', import.meta.url).pathname;
const service = process.env.AISLES_EDGE_SERVICE;
let configPath = baseConfig;
if (service !== undefined && service !== 'aisles-edge') {
  if (!/^aisles-edge-[a-z0-9-]+$/.test(service)) throw new Error(`AISLES_EDGE_SERVICE must name an aisles-edge-* Worker, not ${service}`);
  configPath = join(mkdtempSync(join(tmpdir(), 'aisles-operator-')), 'operator.wrangler.jsonc');
  writeFileSync(configPath, readFileSync(baseConfig, 'utf8').replace('"service": "aisles-edge"', `"service": "${service}"`));
}
const proxy = await getPlatformProxy<Env>({ configPath });
try {
  const { OPERATOR, EDGE_R2 } = proxy.env;
  let output: unknown;
  switch (command) {
    case 'pointer': output = await OPERATOR.readPointer(clientId!); break;
    case 'spend': output = await OPERATOR.spend(clientId!); break;
    case 'history': output = await OPERATOR.history(clientId!, Number(rest[0] ?? 20)); break;
    case 'upload-draft': {
      const body = readFileSync(rest[0]!, 'utf8');
      const table = LayoutTableSchema.parse(JSON.parse(body));
      if (table.clientId !== clientId) throw new Error(`table is for ${table.clientId}, not ${clientId}`);
      const key = draftKey({ clientId: clientId! }, table.tableVersion);
      await EDGE_R2.put(key, body, { httpMetadata: { contentType: 'application/json' } });
      output = { uploaded: key, review: table.review, rendered: table.validation.rendered };
      break;
    }
    case 'upload-preview': {
      const dir = rest[0]!;
      const index = PreviewIndexSchema.parse(JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')));
      if (index.clientId !== clientId) throw new Error(`previews are for ${index.clientId}, not ${clientId}`);
      const prefix = previewPrefix(clientId!, index.tableVersion);
      for (const page of index.pages) {
        await EDGE_R2.put(prefix + page.path, readFileSync(join(dir, page.path), 'utf8'), { httpMetadata: { contentType: 'text/html; charset=utf-8' } });
      }
      // The index goes last, so a reader that finds it finds every page it names.
      await EDGE_R2.put(prefix + 'index.json', JSON.stringify(index), { httpMetadata: { contentType: 'application/json' } });
      output = { uploaded: prefix, pages: index.pages.length };
      break;
    }
    case 'upload-inputs': {
      const manifestBody = readFileSync(args[0]!, 'utf8');
      const copySetBody = readFileSync(args[1]!, 'utf8');
      const manifest = PageManifestSchema.parse(JSON.parse(manifestBody));
      const copySet = ApprovedCopySetSchema.parse(JSON.parse(copySetBody));
      if (manifest.clientId !== copySet.clientId) {
        throw new Error(`manifest is for ${manifest.clientId}, but copy set is for ${copySet.clientId}`);
      }
      output = await OPERATOR.uploadInputs(manifest.clientId, manifestBody, copySetBody);
      break;
    }
    case 'publish': output = await OPERATOR.publish(clientId!, rest[0]!, rest[1]!); break;
    case 'rollback': output = await OPERATOR.rollback(clientId!, rest[0]!, rest[1]!); break;
    case 'program': output = await OPERATOR.setProgram(clientId!, rest[0] as 'on' | 'off', rest[1]!); break;
    case 'check': {
      const check = SampleSizeCheckSchema.parse(JSON.parse(readFileSync(rest[0]!, 'utf8')));
      output = await OPERATOR.storeCheck(clientId!, check);
      break;
    }
    case 'launch': {
      if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required to read the order join proof');
      const sql = postgres(process.env.DATABASE_URL, { max: 1, connect_timeout: 5 });
      try {
        const joins = await readJoinProof(sql, clientId!);
        output = await OPERATOR.launch(clientId!, { checkId: rest[0]!, runId: rest[1]!, conversionWindowDays: Number(rest[2]), refundWindowDays: Number(rest[3]), actor: rest[4]!, joins });
      } finally { await sql.end({ timeout: 5 }); }
      break;
    }
    case 'stop': output = await OPERATOR.stop(clientId!, rest[0]!); break;
    case 'mark-read': output = await OPERATOR.markRead(clientId!, rest[0]!, rest[1]!); break;
    case 'run': output = await OPERATOR.readPointer(clientId!); break;
    case 'zone': output = await OPERATOR.setZone(clientId!, rest[0]!, rest[1] as 'off' | 'current', rest[2]!); break;
    default: throw new Error(`unknown command ${command}`);
  }
  console.log(JSON.stringify(output, null, 2));
} finally {
  await proxy.dispose();
}
