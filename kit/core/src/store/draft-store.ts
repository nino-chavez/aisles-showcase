import { hashLayoutTable } from '../compile/assemble.js';
import { validateDraftTable } from '../validation/structural.js';
import { LayoutTableSchema, type LayoutTable } from '../contracts/layout-table-and-pointer.js';
import type { R2BucketLike } from './bucket.js';
import type { FactId } from '../contracts/page-manifest.js';
import type { ProductFacts } from '../contracts/commerce-connector.js';

export interface DraftRoute {
  clientId: string;
}

// The content hash is public and unkeyed, so it proves consistency, not that the table was sealed: anyone can edit a
// sealed table and recompute the hash, including its passedAt. The store therefore re-runs structural validation,
// at a date the caller supplies (never one read from the table, and never the clock), against the inputs the table
// must satisfy, and refuses a table that no longer passes.
export interface DraftValidationContext {
  manifest: unknown;
  brandConfig: unknown;
  copyVariants: unknown;
  asOf: string;
  declaredFacts?: FactId[];
  products?: ProductFacts[];
  catalogSnapshotId?: string;
}

export type PutDraftResult =
  | { ok: true; table: LayoutTable }
  | { ok: false; reason: 'already_exists' | 'corrupt' | 'wrong_client' | 'invalid_key' | 'not_valid' };

export type GetDraftResult =
  | { ok: true; table: LayoutTable }
  | { ok: false; reason: 'not_found' | 'corrupt' | 'wrong_client' | 'invalid_key' };

// A slash in either segment would let two tenants build the same key: client 'a' with version 'b/drafts/v' and
// client 'a/drafts/b' with version 'v' both give clients/a/drafts/b/drafts/v.json. The tenant prefix must isolate
// (03-technical-architecture.md:325), so an empty segment or one containing '/' is refused before any bucket call.
function isKeySegment(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !value.includes('/');
}

export function draftKey(route: DraftRoute, tableVersion: string): string {
  // 04-contracts.md:362 fixes the route-derived immutable draft key.
  return `clients/${route.clientId}/drafts/${tableVersion}.json`;
}

function hasMatchingHash(table: LayoutTable): boolean {
  const { contentHash, ...tableWithoutHash } = table;
  return hashLayoutTable(tableWithoutHash) === contentHash;
}

export async function putDraft(
  bucket: R2BucketLike,
  route: DraftRoute,
  table: unknown,
  context: DraftValidationContext,
): Promise<PutDraftResult> {
  let clientId: unknown;
  try {
    clientId = route?.clientId;
  } catch {
    return { ok: false, reason: 'invalid_key' };
  }
  if (!isKeySegment(clientId)) return { ok: false, reason: 'invalid_key' };

  // Parse once, inside a guard, so an accessor or proxy that throws becomes 'corrupt', never an exception.
  let parsedTable: LayoutTable;
  try {
    const parsed = LayoutTableSchema.safeParse(table);
    if (!parsed.success) return { ok: false, reason: 'corrupt' };
    parsedTable = parsed.data;
  } catch {
    return { ok: false, reason: 'corrupt' };
  }
  if (parsedTable.clientId !== clientId) return { ok: false, reason: 'wrong_client' };
  if (!hasMatchingHash(parsedTable)) return { ok: false, reason: 'corrupt' };
  if (!isKeySegment(parsedTable.tableVersion)) return { ok: false, reason: 'invalid_key' };

  try {
    const revalidated = validateDraftTable({
      table: parsedTable,
      manifest: context.manifest,
      brandConfig: context.brandConfig,
      copyVariants: context.copyVariants,
      asOf: context.asOf,
      declaredFacts: context.declaredFacts,
      products: context.products,
      catalogSnapshotId: context.catalogSnapshotId,
    });
    if (!revalidated.ok) return { ok: false, reason: 'not_valid' };
  } catch {
    return { ok: false, reason: 'not_valid' };
  }

  const stored = await bucket.put(
    draftKey({ clientId }, parsedTable.tableVersion),
    JSON.stringify(parsedTable),
    {
      onlyIf: new Headers({ 'If-None-Match': '*' }),
      httpMetadata: { contentType: 'application/json' },
    },
  );
  return stored === null
    ? { ok: false, reason: 'already_exists' }
    : { ok: true, table: parsedTable };
}

export async function getDraft(
  bucket: R2BucketLike,
  route: DraftRoute,
  tableVersion: string,
): Promise<GetDraftResult> {
  if (!isKeySegment(route?.clientId) || !isKeySegment(tableVersion)) {
    return { ok: false, reason: 'invalid_key' };
  }
  const object = await bucket.get(draftKey(route, tableVersion));
  if (object === null) {
    return { ok: false, reason: 'not_found' };
  }

  let body: unknown;
  try {
    body = JSON.parse(await object.text());
  } catch {
    return { ok: false, reason: 'corrupt' };
  }

  const parsed = LayoutTableSchema.safeParse(body);
  if (!parsed.success || !hasMatchingHash(parsed.data)) {
    return { ok: false, reason: 'corrupt' };
  }
  if (parsed.data.clientId !== route.clientId) {
    return { ok: false, reason: 'wrong_client' };
  }
  // The key names the version, so a stored table of another version is misplaced, not valid (ADR-0010: one
  // immutable object per version).
  if (parsed.data.tableVersion !== tableVersion) {
    return { ok: false, reason: 'corrupt' };
  }
  return { ok: true, table: parsed.data };
}
