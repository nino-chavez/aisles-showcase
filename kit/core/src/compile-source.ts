import { z } from 'zod';
import { BrandConfigSchema } from './contracts/brand-config.js';
import { CopyVariantSchema } from './contracts/copy-variant-and-approved-asset.js';
import { FactIdSchema, PageManifestSchema } from './contracts/page-manifest.js';
import type { LayoutTable } from './contracts/layout-table-and-pointer.js';
import { validateDraftTable } from './validation/structural.js';
import { CompileZoneTestsSchema } from './compile/zone-tests.js';
import { canonicalSerialize } from './compile/canonical-serialization.js';
import { FrozenCatalogSnapshotSchema } from './contracts/commerce-connector.js';

/** The exact database snapshot consumed by the compiler, including its review provenance. */
export const CompileSourceSnapshotSchema = z.object({
  manifest: PageManifestSchema,
  brandConfig: BrandConfigSchema,
  copyVariants: z.array(CopyVariantSchema).min(1),
  sourceImportId: z.uuid(),
  sourceHash: z.string().regex(/^[0-9a-f]{64}$/),
  asOf: z.iso.date(),
  declaredFacts: z.array(FactIdSchema).optional(),
  zoneTests: CompileZoneTestsSchema.optional(),
  catalogSnapshot: FrozenCatalogSnapshotSchema.optional(),
}).passthrough();
export type CompileSourceSnapshot = z.infer<typeof CompileSourceSnapshotSchema>;
export const COMPILE_SOURCE_MAX_BYTES = 1_048_576;

export function compileSourceKey(clientId: string, digest: string): string {
  if (!clientId || clientId.trim() !== clientId || /[\\/\x00-\x1f\x7f]/.test(clientId)
    || clientId === '.' || clientId === '..' || !/^[0-9a-f]{64}$/.test(digest)) throw new Error('invalid_compile_source_identity');
  return `clients/${clientId}/compile-sources/${digest}.json`;
}

/** Resolves saved source bytes without substituting a registered reference fixture. */
export async function verifyCompileSource(bytes: Uint8Array, table: LayoutTable): Promise<CompileSourceSnapshot | null> {
  if (!bytes.byteLength || bytes.byteLength > COMPILE_SOURCE_MAX_BYTES) return null;
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer))]
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
  if (hash !== table.builtFrom.approvedCopySet) return null;
  try {
    const source = CompileSourceSnapshotSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
    if (source.manifest.clientId !== table.clientId || source.brandConfig.clientId !== table.clientId
      || source.copyVariants.some(copy => copy.clientId !== table.clientId)
      || source.manifest.manifestVersion !== table.builtFrom.manifestVersion
      || source.brandConfig.configVersion !== table.builtFrom.configVersion
      || (source.catalogSnapshot !== undefined && source.catalogSnapshot.snapshotId !== table.builtFrom.catalogSnapshot)) return null;
    if (canonicalSerialize(source.zoneTests ?? []) !== canonicalSerialize(table.zoneTests)) return null;
    if (!validateDraftTable({
      ...source,
      table,
      products: source.catalogSnapshot?.products,
      catalogSnapshotId: source.catalogSnapshot?.snapshotId,
    }).ok) return null;
    return source;
  } catch { return null; }
}
