import {compileDraft,createMemoryBucket,validateDraftTable} from 'aisles-core';
import {PageManifestSchema} from 'aisles-core/drafts';
import {describe,expect,it} from 'vitest';
import {normalizeTrustedCopyImport,canonicalJson} from './copy-import.js';
import {copyImportFixture} from './db/copy-import-fixture.js';
import {createTestDatabase} from './db/testing.js';
import kibbleManifest from '$lib/fixtures/kibble-reference-3.manifest.json';
import kibbleConfig from '$lib/fixtures/kibble-reference-2.config.json';
import kibbleCopySet from '$lib/fixtures/synthetic-copy-1.copy-set.json';
import { kibbleBrandConfig, kibbleCopyVariants, kibbleDeclaredFacts, kibblePageManifest } from 'aisles-core/reference/kibble';

function kibbleImportFixture(){
 const manifest=structuredClone(kibbleManifest), brandConfig=structuredClone(kibbleConfig);
 (brandConfig as {policies:unknown[]}).policies=[{id:'synthetic-reviewed-copy',revision:'r1',effectiveAt:'2026-01-01'}];
 const variants=kibbleCopySet.variants
  .filter(variant=>!variant.id.includes('-broaden-search')&&!variant.id.includes('-category-recovery'))
  .map(variant=>({...variant,dependsOn:[{policy:'synthetic-reviewed-copy',revision:'r1'}]}));
 const slotAssignments=[...new Map(variants.map(variant=>{
  const assignment={...variant.slot,locale:variant.locale,policyIds:['synthetic-reviewed-copy'],allowedPlaceholders:[]};
  return [`${assignment.pageType}\u0000${assignment.zoneId}\u0000${assignment.slotId}\u0000${assignment.locale}`,assignment];
 })).values()];
 return {requestId:'kibble-fixed-copy',expectedImportId:null,manifest,brandConfig,variants,slotAssignments,removeContexts:[],removeVariantIds:[],sourceReference:'synthetic:config-review-1',evidenceReference:'synthetic:content-review-1'};
}

describe('restricted reviewed copy import',()=>{
 it('binds canonical exact content while excluding reported approval',async()=>{
  expect(canonicalJson({b:{z:1,a:2},a:3})).toBe('{"a":3,"b":{"a":2,"z":1}}');
  const input=copyImportFixture(), result=await normalizeTrustedCopyImport(input);
  expect(result.contexts).toHaveLength(1);expect(result.payloadHash).toMatch(/^[0-9a-f]{64}$/);
  const payload=JSON.parse(result.payloadJson), content=JSON.parse(payload.validations[0].contentJson);
  expect(content).toEqual({id:'one',clientId:input.manifest.clientId,slot:input.variants[0].slot,locale:'en-US',text:input.variants[0].text,tags:[],dependsOn:input.variants[0].dependsOn});
  const mixed=copyImportFixture();mixed.variants=['a','A'].map(id=>({...mixed.variants[0]!,id}));
  expect((await normalizeTrustedCopyImport(mixed)).validations.map(v=>v.variantId)).toEqual(['A','a']);
  expect(payload.manifestJson).toBe(canonicalJson(PageManifestSchema.parse(input.manifest)));
  const reordered=Object.fromEntries(Object.entries(input).reverse()) as typeof input;
  reordered.manifest=Object.fromEntries(Object.entries(input.manifest).reverse()) as typeof input.manifest;
  expect((await normalizeTrustedCopyImport(reordered)).payloadJson).toBe(result.payloadJson);
 });
 it('binds only supplied Core declared facts into the reviewed payload',async()=>{
  const supplied=copyImportFixture();supplied.declaredFacts=[...kibbleDeclaredFacts];
  const normalized=await normalizeTrustedCopyImport(supplied);
  expect(JSON.parse(normalized.payloadJson).declaredFacts).toEqual(kibbleDeclaredFacts);
  await expect(normalizeTrustedCopyImport({...copyImportFixture(),declaredFacts:['result-count','result-count']})).rejects.toThrow('duplicate declared facts');
  await expect(normalizeTrustedCopyImport({...copyImportFixture(),declaredFacts:['available-now']})).rejects.toThrow();
  const older=copyImportFixture();delete (older as {declaredFacts?: unknown}).declaredFacts;
  expect(JSON.parse((await normalizeTrustedCopyImport(older)).payloadJson).declaredFacts).toEqual([]);
 });
 it('keeps missing declarations absent so fact-dependent Kibble copy fails Core validation',async()=>{
  const products=[{id:'synthetic-product',categories:['synthetic-category'],inStock:true,priceBand:'mid' as const,attributes:{}}];
  const provider={id:'synthetic',version:'1',classify:async()=>({state:'unclear',probabilities:{unclear:1},certainty:1}),choose:async(questions:any[])=>questions.map(question=>({id:question.id,choice:question.options[0]!.id,probabilities:{}})),score:async(questions:any[])=>questions.map(question=>({id:question.id,level:question.levels[0]!,probabilities:{}}))};
  const compiled=await compileDraft({manifest:kibblePageManifest,brandConfig:kibbleBrandConfig,copyVariants:kibbleCopyVariants,declaredFacts:kibbleDeclaredFacts,provider,budget:{reserve:async()=>true},timeoutMs:100,bucket:createMemoryBucket(),route:{clientId:'kibble-and-co'},tableVersion:'declared-facts-test',products,catalogSnapshot:'synthetic',approvedCopySet:'synthetic',asOf:'2026-10-01'});
  expect(compiled.ok).toBe(true);if(!compiled.ok) throw new Error(JSON.stringify(compiled));
  expect(validateDraftTable({table:compiled.draft,manifest:kibblePageManifest,brandConfig:kibbleBrandConfig,copyVariants:kibbleCopyVariants,declaredFacts:[],products,catalogSnapshotId:'synthetic',asOf:'2026-10-01'}).ok).toBe(false);
 });
 it('refuses absent mapping, invented vocabulary, conflicting identity and malformed source',async()=>{
  const cases:[string,(input:ReturnType<typeof copyImportFixture>)=>void][]=[
   ['explicit slot assignment',i=>{i.slotAssignments=[];}],
   ['duplicate variant ID',i=>{i.variants.push(i.variants[0]!);}],
   ['placeholder vocabulary',i=>{i.slotAssignments[0]!.allowedPlaceholders=['price'];}],
   ['placeholder mapping',i=>{i.variants[0]!.text='{{price}}';}],
   ['unknown policy',i=>{i.slotAssignments[0]!.policyIds=['unknown'];}],
   ['duplicate config policy',i=>{i.brandConfig.policies.push(i.brandConfig.policies[0]!);}],
   ['variant policies',i=>{i.variants[0]!.dependsOn.push(i.variants[0]!.dependsOn[0]!);}],
   ['client IDs differ',i=>{i.brandConfig.clientId='elsewhere';}],
   ['source client',i=>{i.variants[0]!.clientId='elsewhere';}],
   ['does not exist',i=>{i.slotAssignments[0]!.slotId='absent';}],
   ['named policy',i=>{i.slotAssignments[0]!.policyIds=[];}],
   ['unsupported slot or locale',i=>{i.slotAssignments[0]!.locale='not a locale';}],
   ['duplicate slot assignment',i=>{i.slotAssignments.push(i.slotAssignments[0]!);}],
   ['cannot import and remove',i=>{i.removeVariantIds=['one'];}],
   ['cannot import and remove',i=>{i.removeContexts=[i.slotAssignments[0]!];}],
   ['expectedImportId',i=>{i.expectedImportId='bogus';}],
   ['sourceReference',i=>{i.sourceReference='';}],
   ['evidenceReference',i=>{i.evidenceReference='';}],
   ['requestId',i=>{i.requestId='';}]
  ];
  for(const [message,mutate] of cases){const input=copyImportFixture();mutate(input);await expect(normalizeTrustedCopyImport(input),message).rejects.toThrow(message);}
 });
 it('imports the complete manifest-referenced Kibble copy set with fixed and dynamic contexts kept distinct',async()=>{
  const input=kibbleImportFixture(), result=await normalizeTrustedCopyImport(input);
  expect(result.validations).toHaveLength(input.variants.length);
  const contexts=new Set(result.contexts.map(context=>`${context.pageType}.${context.zoneId}.${context.slotId}`));
  expect(contexts.has('home.fixed-chrome.tagline')).toBe(true);
  expect(contexts.has('home.service-proof.delivery-title')).toBe(true);
  expect(contexts.has('category-listing.category-header.product-singular')).toBe(true);
  expect(contexts.has('home.hero.eyebrow')).toBe(true);
 });
 it('admits only manifest-referenced variants in fixed-only contexts',async()=>{
  const accepted=kibbleImportFixture();accepted.variants=accepted.variants.filter(variant=>['chrome-footer-tagline','service-proof-delivery-title','category-header-product-singular','search-empty-eyebrow-merchant-baseline'].includes(variant.id));
  accepted.slotAssignments=accepted.slotAssignments.filter(assignment=>accepted.variants.some(variant=>assignment.pageType===variant.slot.pageType&&assignment.zoneId===variant.slot.zoneId&&assignment.slotId===variant.slot.slotId&&assignment.locale===variant.locale));
  await expect(normalizeTrustedCopyImport(accepted)).resolves.toBeDefined();

  const arbitrary=structuredClone(accepted);arbitrary.manifest.pageTypes[0]!.label='pretend-fixed-copy';arbitrary.variants[0]!.id='pretend-fixed-copy';
  await expect(normalizeTrustedCopyImport(arbitrary)).rejects.toThrow('fixed copy context');
  const unused=structuredClone(accepted);unused.slotAssignments.push({pageType:'home',zoneId:'fixed-chrome',slotId:'unused',locale:'en-US',policyIds:['synthetic-reviewed-copy'],allowedPlaceholders:[]});
  await expect(normalizeTrustedCopyImport(unused)).rejects.toThrow('does not exist');
  const mixed=structuredClone(accepted);const fixed=mixed.variants.find(variant=>variant.id==='chrome-footer-tagline')!;mixed.variants.push({...fixed,id:'not-a-fixed-reference',text:'not approved by the manifest'});
  await expect(normalizeTrustedCopyImport(mixed)).rejects.toThrow('fixed copy context');
  const wrongContext=structuredClone(accepted);wrongContext.variants.push({...fixed,id:'home-hero-eyebrow-merchant-baseline',text:'dynamic copy cannot enter a fixed context'});
  await expect(normalizeTrustedCopyImport(wrongContext)).rejects.toThrow('fixed copy context');
  const malformed=structuredClone(accepted);(malformed.manifest.contentRecords as Record<string,{props:unknown}>)['chrome-footer-copy']!.props='free literal';
  await expect(normalizeTrustedCopyImport(malformed)).rejects.toThrow();
 });
 it('derives the same bounded fixed references in the migrated PostgreSQL function',async()=>{
  const manifest=structuredClone(kibbleManifest);manifest.pageTypes[0]!.label='pretend-fixed-copy';
  const database=await createTestDatabase();
  try {
   const {rows}=await database.db.query<{variant_id:string}>('select variant_id from private.trusted_copy_fixed_reference_ids($1::jsonb)',[JSON.stringify(manifest)]);
   const ids=new Set(rows.map(row=>row.variant_id));
   expect(ids.has('chrome-footer-tagline')).toBe(true);
   expect(ids.has('service-proof-delivery-title')).toBe(true);
   expect(ids.has('category-header-product-singular')).toBe(true);
   expect(ids.has('search-empty-eyebrow-merchant-baseline')).toBe(true);
   expect(ids.has('pretend-fixed-copy')).toBe(false);
  } finally {await database.db.close();}
 });
});
