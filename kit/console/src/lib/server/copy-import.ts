import { FrozenCatalogSnapshotSchema } from 'aisles-core';
import { BrandConfigSchema, CopyVariantSchema, FactIdSchema, PageManifestSchema } from 'aisles-core/drafts';

export type SlotKey = { pageType: string; zoneId: string; slotId: string; locale: string };
type Assignment = SlotKey & { policyIds: string[]; allowedPlaceholders: string[] };
export type TrustedCopyImport = {
 requestId: string; expectedImportId: string | null;
 manifest: unknown; brandConfig: unknown; variants: unknown; slotAssignments: unknown;
 removeContexts: unknown; removeVariantIds: unknown;
 declaredFacts?: unknown;
 catalogSnapshot?: unknown;
 sourceReference: string; evidenceReference: string;
};
// The Core parser owns field types and meanings. This closed-envelope check is
// intentionally only an ingress guard: it prevents a permissive object parser
// from deleting an unreviewed field before the authorized payload is sealed.
function closedCatalogEnvelope(value: unknown): void {
 if (value === undefined) return;
 const snapshot=object(value,'catalogSnapshot');
 if (Object.keys(snapshot).length!==2 || !Object.hasOwn(snapshot,'snapshotId') || !Object.hasOwn(snapshot,'products')) throw new Error('invalid catalog snapshot fields');
 if (!Array.isArray(snapshot.products)) throw new Error('catalog snapshot products must be an array');
 for (const product of snapshot.products) {
  const record=object(product,'catalog product');
  if (Object.keys(record).length!==5 || !['id','categories','inStock','priceBand','attributes'].every(key=>Object.hasOwn(record,key))) throw new Error('invalid catalog product fields');
 }
}
// This bounded importer supports the noncommercial examples in the copy contract.
// Adding vocabulary requires a contract change; a caller cannot define new tokens.
const placeholders = new Set(['brand-name', 'category-name', 'product-name']);
export function canonicalJson(value: unknown): string {
 if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
 if (value !== null && typeof value === 'object') return `{${Object.entries(value).filter(([,v]) => v !== undefined).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0).map(([k,v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
 return JSON.stringify(value);
}
const hash = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), byte => byte.toString(16).padStart(2, '0')).join('');
const object = (value: unknown, label: string): Record<string, unknown> => {
 if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
 return value as Record<string, unknown>;
};
const reference = (value: unknown, label: string, max = 256): string => {
 if (typeof value !== 'string' || value.trim() !== value || value.length < 1 || value.length > max) throw new Error(`${label} is required`);
 return value;
};
const strings = (value: unknown, label: string): string[] => {
 if (!Array.isArray(value)) throw new Error(`${label} must be an explicit array`);
 const result = value.map(v => reference(v, label, 128));
 if (new Set(result).size !== result.length) throw new Error(`duplicate ${label}`);
 return result.sort();
};
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const key = (a: SlotKey) => `${a.pageType}\u0000${a.zoneId}\u0000${a.slotId}\u0000${a.locale}`;
const slotKey = (raw: unknown): SlotKey => {
 const value = object(raw, 'slot assignment');
 const result = Object.fromEntries(['pageType','zoneId','slotId','locale'].map(field => [field, reference(value[field], field, 128)])) as SlotKey;
 if (![result.pageType,result.zoneId,result.slotId].every(v => /^[a-z0-9-]+$/.test(v)) || !/^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/.test(result.locale)) throw new Error('unsupported slot or locale');
 return result;
};
const uniqueSlots = (items: SlotKey[]) => {
 if (new Set(items.map(key)).size !== items.length) throw new Error('duplicate slot assignment');
};

/** IDs the accepted manifest resolves without offering a copy-slot choice. */
function fixedCopyVariantIds(manifest: ReturnType<typeof PageManifestSchema.parse>): Set<string> {
 const ids = new Set<string>();
 const recordLeaves = (value: unknown): void => {
  if (typeof value === 'string') ids.add(value);
  else if (Array.isArray(value)) value.forEach(recordLeaves);
  else if (value !== null && typeof value === 'object') Object.values(value).forEach(recordLeaves);
 };
 for (const record of Object.values(manifest.contentRecords)) recordLeaves(record.props);
 for (const computation of Object.values(manifest.computedCopy)) for (const part of computation.parts) {
  if ('approved' in part) ids.add(part.approved);
  if ('inflect' in part) { ids.add(part.inflect.singular); ids.add(part.inflect.plural); }
 }
 const mountBindings = (bind: Record<string, unknown>) => {
  for (const binding of Object.values(bind)) if (binding !== null && typeof binding === 'object' && 'copyVariant' in binding && typeof binding.copyVariant === 'string') ids.add(binding.copyVariant);
 };
 for (const candidate of Object.values(manifest.candidates)) mountBindings(candidate.bind);
 if (manifest.fixedChrome) { mountBindings(manifest.fixedChrome.header.bind); mountBindings(manifest.fixedChrome.footer.bind); }
 for (const page of manifest.pageTypes) {
  if (page.fixedScaffold) mountBindings(page.fixedScaffold.bind);
  for (const region of page.conditionalRegions ?? []) for (const branch of region.branches) mountBindings(branch.region.bind);
 }
 return ids;
}

/** Structural validation only. The database separately requires a protected review authorization for this exact digest. */
export async function normalizeTrustedCopyImport(input: TrustedCopyImport) {
 const requestId = reference(input.requestId, 'requestId', 128);
 if (input.expectedImportId !== null && (typeof input.expectedImportId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.expectedImportId))) throw new Error('expectedImportId must be null or a UUID');
 const manifest = PageManifestSchema.parse(input.manifest), config = BrandConfigSchema.parse(input.brandConfig);
 if (manifest.clientId !== config.clientId) throw new Error('manifest and config client IDs differ');
 const variantsValue = Array.isArray(input.variants) ? input.variants : object(input.variants, 'variants').variants;
 if (!Array.isArray(variantsValue)) throw new Error('variants must be an array');
 const variants = variantsValue.map(value => CopyVariantSchema.parse(value));
 if (variants.some(v => v.clientId !== manifest.clientId)) throw new Error('variant client ID differs from source client');
 const rawAssignments = Array.isArray(input.slotAssignments) ? input.slotAssignments : object(input.slotAssignments, 'slotAssignments').assignments;
 if (!Array.isArray(rawAssignments) || !Array.isArray(input.removeContexts)) throw new Error('assignments and removals must be explicit arrays');
 const assignments: Assignment[] = rawAssignments.map(raw => {
  const value = object(raw, 'slot assignment');
  const policyIds = strings(value.policyIds, 'policy IDs'), allowedPlaceholders = strings(value.allowedPlaceholders, 'placeholders');
  if (policyIds.length === 0) throw new Error('named policy dependencies are required');
  if (allowedPlaceholders.some(token => !placeholders.has(token))) throw new Error('unsupported placeholder vocabulary');
  return {...slotKey(raw),policyIds,allowedPlaceholders};
 }).sort((a,b) => compare(key(a),key(b)));
 const removeContexts = input.removeContexts.map(slotKey).sort((a,b) => compare(key(a),key(b)));
 const removeVariantIds = strings(input.removeVariantIds, 'removed variant IDs');
 // Facts are adapter declarations, not an availability claim inferred from the manifest.
 // Keep their supplied order in the digest and snapshot; Core treats the list as a set.
 const declaredFacts = FactIdSchema.array().parse(input.declaredFacts ?? []);
 if (new Set(declaredFacts).size !== declaredFacts.length) throw new Error('duplicate declared facts');
 uniqueSlots(assignments); uniqueSlots(removeContexts);
 const slots = new Set<string>();
 for (const page of manifest.pageTypes) for (const zone of page.zones) for (const slot of zone.copySlots ?? []) {
  const identity = `${page.id}\u0000${zone.id}\u0000${slot.id}`;
  if (slots.has(identity)) throw new Error('duplicate manifest copy slot');
  slots.add(identity);
 }
 const fixedIds = fixedCopyVariantIds(manifest);
 const policies = new Map(config.policies.map(p => [p.id,p.revision]));
 if (policies.size !== config.policies.length) throw new Error('duplicate config policy');
 const bySlot = new Map(assignments.map(a => [key(a),a]));
 for (const a of assignments) {
  if (a.policyIds.some(id => !policies.has(id))) throw new Error('slot assignment uses an unknown policy');
 }
 for (const a of assignments) {
  const identity = `${a.pageType}\u0000${a.zoneId}\u0000${a.slotId}`;
  if (slots.has(identity)) continue;
  const contextualVariants = variants.filter(v => key({...v.slot,locale:v.locale}) === key(a));
  if (contextualVariants.length === 0) throw new Error('slot assignment does not exist in manifest');
  if (contextualVariants.some(v => !fixedIds.has(v.id))) throw new Error('fixed copy context must contain only referenced variants');
 }
 if (removeContexts.some(a => bySlot.has(key(a)))) throw new Error('cannot import and remove the same context');
 const seen = new Set<string>();
 for (const v of variants) {
  reference(v.id, 'variant ID', 128);
  if (seen.has(v.id)) throw new Error('duplicate variant ID');
  seen.add(v.id);
  const a = bySlot.get(key({...v.slot,locale:v.locale}));
  if (!a) throw new Error('every imported variant needs an explicit slot assignment');
  if (!slots.has(`${v.slot.pageType}\u0000${v.slot.zoneId}\u0000${v.slot.slotId}`) && !fixedIds.has(v.id)) throw new Error('fixed copy context requires a referenced variant');
  const deps = new Map(v.dependsOn.map(d => [d.policy,d.revision]));
  if (deps.size !== v.dependsOn.length || deps.size !== a.policyIds.length || a.policyIds.some(id => deps.get(id) !== policies.get(id))) throw new Error('variant policies do not match explicit slot assignment');
  const tokens = [...v.text.matchAll(/\{\{([a-z0-9-]+)\}\}/g)].map(m => m[1]!);
  if (v.text.length < 1 || v.text.length > 10000 || /\{\{|\}\}/.test(v.text.replace(/\{\{[a-z0-9-]+\}\}/g,'')) || tokens.some(t => !a.allowedPlaceholders.includes(t))) throw new Error('variant has a missing or unsupported placeholder mapping');
 }
 if (removeVariantIds.some(id => seen.has(id))) throw new Error('cannot import and remove the same variant');
 const validations = variants.map(v => ({variantId:v.id,contentJson:canonicalJson({id:v.id,clientId:v.clientId,slot:v.slot,locale:v.locale,text:v.text,tags:v.tags,dependsOn:v.dependsOn})})).sort((a,b) => compare(a.variantId,b.variantId));
 const manifestJson = canonicalJson(manifest), configJson = canonicalJson(config);
 closedCatalogEnvelope(input.catalogSnapshot);
 const catalogSnapshot = input.catalogSnapshot === undefined ? undefined : FrozenCatalogSnapshotSchema.parse(input.catalogSnapshot);
 const payloadJson = canonicalJson({sourceClientId:manifest.clientId,manifestJson,configJson,sourceReference:reference(input.sourceReference,'sourceReference'),evidenceReference:reference(input.evidenceReference,'evidenceReference'),assignments,validations,removeContexts,removeVariantIds,declaredFacts,catalogSnapshot});
 return {requestId,expectedImportId:input.expectedImportId,payloadJson,payloadHash:await hash(payloadJson),manifestHash:await hash(manifestJson),configHash:await hash(configJson),contexts:assignments,validations};
}
