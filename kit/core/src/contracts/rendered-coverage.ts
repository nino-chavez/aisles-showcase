import { z } from 'zod';

import { canonicalSerialize } from '../compile/canonical-serialization.js';
import type { LayoutTable } from './layout-table-and-pointer.js';
import { PreviewIndexSchema } from './preview.js';
import { PublicationSourceIdentitySchema } from './publication.js';

export const EXACT_RENDERED_COVERAGE_VERSION = 1 as const;
export const EXACT_RENDERED_COVERAGE_MAX_LAYOUTS = 512 as const;

const CoverageSegmentSchema = z.string().min(1).max(128)
  .refine((value) => value !== '.' && value !== '..' && !/[\/\\\u0000-\u001f\u007f]/.test(value));
export const RenderedVariantSchema = z.enum(['page', 'results', 'empty']);
export type RenderedVariant = z.infer<typeof RenderedVariantSchema>;

const OrdinaryRenderedCoverageTupleSchema = z.object({
  coverageVersion: z.literal(EXACT_RENDERED_COVERAGE_VERSION),
  kind: z.literal('ordinary'),
  pageType: CoverageSegmentSchema,
  state: CoverageSegmentSchema,
  variant: RenderedVariantSchema,
}).strict();

const ZoneTestRenderedCoverageTupleSchema = z.object({
  coverageVersion: z.literal(EXACT_RENDERED_COVERAGE_VERSION),
  kind: z.literal('zone-test'),
  pageType: CoverageSegmentSchema,
  state: CoverageSegmentSchema,
  testId: CoverageSegmentSchema,
  arm: z.enum(['candidate', 'default']),
  variant: RenderedVariantSchema,
}).strict();

export const ExactRenderedCoverageTupleSchema = z.discriminatedUnion('kind', [
  OrdinaryRenderedCoverageTupleSchema,
  ZoneTestRenderedCoverageTupleSchema,
]);
export type ExactRenderedCoverageTuple = z.infer<typeof ExactRenderedCoverageTupleSchema>;

const DigestPathSchema = z.object({
  path: z.string().min(1).max(1024),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();
const ExactDigestPathSchema = DigestPathSchema.extend({ tuple: ExactRenderedCoverageTupleSchema }).strict();
const LimitationsSchema = z.array(z.string().min(1).max(2048)).max(64);
const ExactZonesSchema = PreviewIndexSchema.shape.pages.element.shape.zones;
const ExactReportZonesSchema = ExactZonesSchema.transform((zones) => Object.fromEntries(
  Object.entries(zones).map(([id, { anchor: _anchor, ...zone }]) => [id, zone]),
));

export const ExactRenderedEvidenceManifestSchema = z.object({
  schemaVersion: z.literal(2),
  complete: z.literal(true),
  kind: z.literal('exact-compiled-draft-render-validation'),
  checkedAt: z.iso.datetime(),
  source: PublicationSourceIdentitySchema,
  report: DigestPathSchema,
  index: DigestPathSchema,
  previewPages: z.array(ExactDigestPathSchema).min(1).max(EXACT_RENDERED_COVERAGE_MAX_LAYOUTS),
  limitations: LimitationsSchema,
}).strict();
export type ExactRenderedEvidenceManifest = z.infer<typeof ExactRenderedEvidenceManifestSchema>;

export const ExactRenderedReportSchema = z.object({
  schemaVersion: z.literal(1),
  source: PublicationSourceIdentitySchema,
  checkedAt: z.iso.datetime(),
  passed: z.literal(true),
  renderedLayouts: z.number().int().positive().max(EXACT_RENDERED_COVERAGE_MAX_LAYOUTS),
  layouts: z.array(z.object({
    tuple: ExactRenderedCoverageTupleSchema,
    zones: ExactReportZonesSchema,
    fallbacks: z.array(z.unknown()).max(0),
    axeViolations: z.array(z.unknown()).max(0),
    emptyZones: z.array(z.string()).max(0).optional(),
    missingZones: z.array(z.string()).max(0).optional(),
  }).strict()).min(1).max(EXACT_RENDERED_COVERAGE_MAX_LAYOUTS),
  unrenderable: z.array(z.unknown()).max(0),
  limitations: LimitationsSchema,
}).strict();
export type ExactRenderedReport = z.infer<typeof ExactRenderedReportSchema>;

export const ExactPreviewIndexSchema = z.object({
  schemaVersion: z.literal(1),
  source: PublicationSourceIdentitySchema,
  renderedAt: z.iso.datetime(),
  pages: z.array(z.object({
    tuple: ExactRenderedCoverageTupleSchema,
    path: z.string().min(1).max(1024),
    zones: ExactZonesSchema,
  }).strict()).min(1).max(EXACT_RENDERED_COVERAGE_MAX_LAYOUTS),
}).strict();
export type ExactPreviewIndex = z.infer<typeof ExactPreviewIndexSchema>;

function variantsFor(pageType: string): readonly RenderedVariant[] {
  // The accepted v1 page contract reserves the literal page type `search` for the
  // results/empty conditional surface. Other page types have one complete page variant.
  return pageType === 'search' ? ['empty', 'results'] : ['page'];
}

/** Core-owned, versioned enumeration. Hosts render these tuples and may not add their own. */
export function enumerateExactRenderedCoverage(table: LayoutTable): ExactRenderedCoverageTuple[] {
  const tuples: ExactRenderedCoverageTuple[] = [];
  for (const [pageType, states] of Object.entries(table.rows)) {
    for (const state of Object.keys(states)) {
      for (const variant of variantsFor(pageType)) {
        tuples.push({ coverageVersion: EXACT_RENDERED_COVERAGE_VERSION, kind: 'ordinary', pageType, state, variant });
      }
    }
  }
  for (const test of table.zoneTests) {
    const states = table.rows[test.pageType];
    // The all-state assignment contract requires a real unclear/default tuple;
    // do not manufacture a coverage row for an accepted source that lacks it.
    if (states?.unclear === undefined) throw new TypeError(`zone test ${test.testId} requires an unclear row`);
    for (const state of Object.keys(states ?? {})) {
      for (const arm of ['candidate', 'default'] as const) {
        for (const variant of variantsFor(test.pageType)) {
          tuples.push({
            coverageVersion: EXACT_RENDERED_COVERAGE_VERSION,
            kind: 'zone-test',
            pageType: test.pageType,
            state,
            testId: test.testId,
            arm,
            variant,
          });
        }
      }
    }
  }
  return tuples.sort((left, right) => canonicalSerialize(left).localeCompare(canonicalSerialize(right)));
}

export function exactRenderedCoverageKey(tuple: ExactRenderedCoverageTuple): string {
  return canonicalSerialize(tuple);
}

export function exactRenderedPagePath(tuple: ExactRenderedCoverageTuple): string {
  const bytes = new TextEncoder().encode(exactRenderedCoverageKey(tuple));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const encoded = btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  return `previews/pages/${tuple.pageType}/${tuple.state}/tuple-${encoded}.html`;
}
