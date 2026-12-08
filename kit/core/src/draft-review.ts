import { z } from 'zod';

import { StoredBrandConfigSchema, type BrandConfig } from './contracts/brand-config.js';
import { ApprovedCopySetSchema, type ApprovedCopySet } from './contracts/copy-variant-and-approved-asset.js';
import { LayoutTableSchema, type LayoutTable } from './contracts/layout-table-and-pointer.js';
import { PageManifestSchema, type PageManifest } from './contracts/page-manifest.js';
import { copySetKey, manifestKey } from './contracts/preview.js';
import { canonicalSerialize } from './compile/canonical-serialization.js';

/** Read-only R2 shape deliberately smaller than the Core write bucket. */
export interface DraftReviewBucket {
  get(key: string): Promise<{ text(): Promise<string> } | null>;
}

export interface DraftReviewInput {
  clientId: string;
  tableVersion: string;
  sourceDigest: string;
  contentHash: string;
}

export interface PublishedTableReviewInput {
  clientId: string;
  tableVersion: string;
}

export type DraftReviewResult =
  | { ok: true; draft: LayoutTable; manifest: PageManifest; config: BrandConfig; copySet: ApprovedCopySet }
  | { ok: false; reason: 'invalid_request' | 'missing' | 'invalid' | 'unavailable' };

export type ReviewInputs = { manifest: PageManifest; config: BrandConfig; copySet: ApprovedCopySet };

export type PublishedTableReviewResult =
  | { ok: true; table: LayoutTable; inputs: ReviewInputs | null }
  | { ok: false; reason: 'invalid_request' | 'missing' | 'invalid' | 'unavailable' };

const keySegment = z.string().min(1).refine((value) => !value.includes('/'), 'must not contain a slash');
const draftInputSchema = z.object({
  clientId: keySegment,
  tableVersion: keySegment,
  sourceDigest: z.string().regex(/^[0-9a-f]{64}$/),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();
const publishedInputSchema = draftInputSchema.pick({ clientId: true, tableVersion: true });

type JsonRead = { ok: true; value: unknown } | { ok: false; reason: 'missing' | 'invalid' | 'unavailable' };

function draftKey(clientId: string, tableVersion: string): string {
  // Kept byte-for-byte with CompileWorkflow's immutable draft key.
  return `clients/${clientId}/drafts/${tableVersion}.json`;
}

function publishedTableKey(clientId: string, tableVersion: string): string {
  // Kept byte-for-byte with the operator's immutable published-table key.
  return `clients/${clientId}/tables/${tableVersion}.json`;
}

async function readJson(bucket: DraftReviewBucket, key: string): Promise<JsonRead> {
  let object: { text(): Promise<string> } | null;
  try {
    object = await bucket.get(key);
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
  if (object === null) return { ok: false, reason: 'missing' };
  let body: string;
  try {
    body = await object.text();
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
  try {
    return { ok: true, value: JSON.parse(body) };
  } catch {
    return { ok: false, reason: 'invalid' };
  }
}

async function hasMatchingContentHash(table: LayoutTable): Promise<boolean> {
  const { contentHash, ...withoutHash } = table;
  try {
    const bytes = new TextEncoder().encode(canonicalSerialize(withoutHash));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const actual = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    return actual === contentHash;
  } catch {
    return false;
  }
}

async function readTable(
  bucket: DraftReviewBucket,
  key: string,
  identity: { clientId: string; tableVersion: string },
): Promise<{ ok: true; table: LayoutTable } | { ok: false; reason: 'missing' | 'invalid' | 'unavailable' }> {
  const raw = await readJson(bucket, key);
  if (!raw.ok) return raw;
  const table = await validateReviewTable(raw.value, identity);
  return table ? { ok: true, table } : { ok: false, reason: 'invalid' };
}

/** Validates a single already-read value; callers retain their exact source bytes. */
export async function validateReviewTable(
  raw: unknown,
  identity: { clientId: string; tableVersion: string },
): Promise<LayoutTable | null> {
  try {
    const parsed = LayoutTableSchema.safeParse(raw);
    if (!parsed.success
      || parsed.data.clientId !== identity.clientId
      || parsed.data.tableVersion !== identity.tableVersion
      || canonicalSerialize(raw) !== canonicalSerialize(parsed.data)
      || !await hasMatchingContentHash(parsed.data)) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

/**
 * Reads only the immutable inputs named by a compiled table. It makes no claim
 * about present eligibility, review status, or whether the table can publish.
 */
export async function readCompiledDraftForReview(
  bucket: DraftReviewBucket,
  input: DraftReviewInput,
): Promise<DraftReviewResult> {
  const request = draftInputSchema.safeParse(input);
  if (!request.success) return { ok: false, reason: 'invalid_request' };
  const { clientId, tableVersion, sourceDigest } = request.data;
  const draft = await readTable(bucket, draftKey(clientId, tableVersion), { clientId, tableVersion });
  if (!draft.ok) return draft;
  if (draft.table.contentHash !== request.data.contentHash || draft.table.builtFrom.approvedCopySet !== sourceDigest) return { ok: false, reason: 'invalid' };

  const inputs = await readInputs(bucket, draft.table);
  return inputs.ok ? { ...inputs, draft: draft.table } : inputs;
}

async function readInputs(bucket: DraftReviewBucket, table: LayoutTable): Promise<({ ok: true } & ReviewInputs) | { ok: false; reason: 'missing' | 'invalid' | 'unavailable' }> {
  const clientId = table.clientId;
  const sourceDigest = table.builtFrom.approvedCopySet;
  const [manifestRaw, copySetRaw, configRaw] = await Promise.all([
    readJson(bucket, manifestKey(clientId, table.builtFrom.manifestVersion)),
    readJson(bucket, copySetKey(clientId, sourceDigest)),
    readJson(bucket, `clients/${clientId}/configs/${table.builtFrom.configVersion}.json`),
  ]);
  if (!manifestRaw.ok) return manifestRaw;
  if (!copySetRaw.ok) return copySetRaw;
  if (!configRaw.ok) return configRaw;

  const manifest = PageManifestSchema.safeParse(manifestRaw.value);
  const copySet = ApprovedCopySetSchema.safeParse(copySetRaw.value);
  const config = StoredBrandConfigSchema.safeParse(configRaw.value);
  if (!manifest.success || !copySet.success || !config.success
    || manifest.data.clientId !== clientId
    || manifest.data.manifestVersion !== table.builtFrom.manifestVersion
    || copySet.data.clientId !== clientId
    || copySet.data.approvedCopySet !== sourceDigest
    || config.data.clientId !== clientId
    || config.data.configVersion !== table.builtFrom.configVersion) {
    return { ok: false, reason: 'invalid' };
  }
  return { ok: true, manifest: manifest.data, config: config.data, copySet: copySet.data };
}

/** Reads an exact immutable published copy; missing and incompatible history stay distinct. */
export async function readPublishedTableForReview(
  bucket: DraftReviewBucket,
  input: PublishedTableReviewInput,
): Promise<PublishedTableReviewResult> {
  const request = publishedInputSchema.safeParse(input);
  if (!request.success) return { ok: false, reason: 'invalid_request' };
  const table = await readTable(bucket, publishedTableKey(request.data.clientId, request.data.tableVersion), request.data);
  if (!table.ok) return table;
  const inputs = await readInputs(bucket, table.table);
  return { ok: true, table: table.table, inputs: inputs.ok ? { manifest: inputs.manifest, config: inputs.config, copySet: inputs.copySet } : null };
}
