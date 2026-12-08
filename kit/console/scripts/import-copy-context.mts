// Structural dry run by default; apply requires a separately authorized digest in Postgres.
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import postgres from 'postgres';
import { normalizeTrustedCopyImport, type TrustedCopyImport } from '../src/lib/server/copy-import.js';

try {
 const {values} = parseArgs({options:{file:{type:'string'},apply:{type:'boolean',default:false}},strict:true,allowPositionals:false});
 if (!values.file) throw new Error('missing file');
 const normalized = await normalizeTrustedCopyImport(JSON.parse(await readFile(values.file,'utf8')) as TrustedCopyImport);
 if (!values.apply) {
  console.log(JSON.stringify({dryRun:true,reviewAuthorizationVerified:false,requestId:normalized.requestId,payloadHash:normalized.payloadHash,manifestHash:normalized.manifestHash,configHash:normalized.configHash,contexts:normalized.contexts.length,validations:normalized.validations.length}));
 } else {
  const databaseUrl = process.env.AISLES_COPY_IMPORT_DATABASE_URL;
  if (!databaseUrl) throw new Error('missing database URL');
  const url = new URL(databaseUrl);
  if (!['postgres:','postgresql:'].includes(url.protocol) || !['127.0.0.1','[::1]'].includes(url.hostname)) throw new Error('explicit loopback database required');
  const sql = postgres(databaseUrl,{max:1,connect_timeout:5,connection:{statement_timeout:10000},onnotice(){}});
  try {
   const [receipt] = await sql`select * from private.import_trusted_copy_context(${normalized.requestId},${normalized.expectedImportId},${normalized.payloadJson})`;
   console.log(JSON.stringify(receipt));
  } finally {await sql.end({timeout:2});}
 }
} catch {
 // Do not echo input, database URLs, driver messages or stack traces.
 console.error('Copy import refused. Check the bundle, explicit --file, and reviewed digest. Apply requires --apply and AISLES_COPY_IMPORT_DATABASE_URL for a bound loopback connection.');
 process.exitCode=1;
}
