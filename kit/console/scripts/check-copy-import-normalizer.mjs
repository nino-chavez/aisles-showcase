// Run with no concurrent writers; restores the exact original source after each probe.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tsImport} from 'tsx/esm/api';
const root=fileURLToPath(new URL('../',import.meta.url));
const path=join(root,'src/lib/server/copy-import.ts'),source=readFileSync(path,'utf8');
const run=()=>spawnSync(process.execPath,[join(root,'node_modules/vitest/vitest.mjs'),'run','--project=server','src/lib/server/copy-import.spec.ts'],{cwd:root,stdio:['ignore','pipe','pipe'],timeout:30000});
const receipt={normalizerNegativeControls:[],cli:[]};
for(const [guard,before,after] of [
 ['canonical key ordering',".sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)", ''],
 ['locale-independent array ordering','(a: string, b: string) => a < b ? -1 : a > b ? 1 : 0','(a: string, b: string) => a.localeCompare(b)'],
 ['duplicate variants',"if (seen.has(v.id)) throw new Error('duplicate variant ID');", '']
]) {
 assert.ok(source.includes(before));
 try{writeFileSync(path,source.replace(before,after));const result=run();assert.equal(result.status,1,String(result.stderr));assert.match(String(result.stdout)+String(result.stderr),/AssertionError/);receipt.normalizerNegativeControls.push({guard,detected:true});}
 finally{writeFileSync(path,source);}
}
assert.equal(run().status,0,'Restored source must pass.');
const {copyImportFixture}=await tsImport('../src/lib/server/db/copy-import-fixture.ts',import.meta.url);
const temp=mkdtempSync(join(tmpdir(),'aisles-copy-cli-'));
try {
 const file=join(temp,'synthetic.json');writeFileSync(file,JSON.stringify(copyImportFixture()));
 const invoke=(args,connection)=>spawnSync(process.execPath,['--import','tsx',join(root,'scripts/import-copy-context.mts'),...args],{cwd:root,env:{...process.env,AISLES_COPY_IMPORT_DATABASE_URL:connection??''},stdio:['ignore','pipe','pipe'],timeout:15000});
 const dry=invoke(['--file',file]);assert.equal(dry.status,0,String(dry.stderr));assert.equal(JSON.parse(String(dry.stdout)).dryRun,true);assert.equal(JSON.parse(String(dry.stdout)).reviewAuthorizationVerified,false);
 receipt.cli.push({action:'structural dry run with no connection',passed:true});
 for(const [label,args,url] of [
  ['missing file',[],undefined],['missing explicit file value',['--file'],undefined],
  ['missing apply URL',['--file',file,'--apply'],undefined],
  ['remote URL denied',['--file',file,'--apply'],'postgresql://sentinel-secret@example.invalid/db'],
  ['argument credential denied',['--file',file,'--database-url','sentinel-secret'],undefined]
 ]){const result=invoke(args,url);assert.equal(result.status,1,label);assert.doesNotMatch(String(result.stderr)+String(result.stdout),/sentinel-secret|example.invalid/);receipt.cli.push({action:label,passed:true});}
} finally {rmSync(temp,{recursive:true,force:true});}
console.log(JSON.stringify(receipt,null,2));
