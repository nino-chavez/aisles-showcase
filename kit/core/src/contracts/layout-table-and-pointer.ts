import { z } from 'zod';

import { IntentStateIdSchema } from './brand-config.js';
import { CandidateIdSchema, CopySlotIdSchema, CopyVariantIdSchema, PageTypeIdSchema as ManifestPageTypeIdSchema, ZoneIdSchema } from './page-manifest.js';

const PageTypeIdSchema = ManifestPageTypeIdSchema;
type PageTypeId = z.infer<typeof PageTypeIdSchema>;
export const CategoryIdSchema = z.string();
export type CategoryId = z.infer<typeof CategoryIdSchema>;
export const ProductIdSchema = z.string();
export type ProductId = z.infer<typeof ProductIdSchema>;

export const ZoneTestDefSchema = z.object({
  testId: z.string(),
  pageType: z.string(),
  zoneId: ZoneIdSchema,
  treatmentByState: z.record(IntentStateIdSchema, CandidateIdSchema),
});
export type ZoneTestDef = z.infer<typeof ZoneTestDefSchema>;

const TableZoneSchema = z.object({
  offered: z.array(CandidateIdSchema),
  show: z.union([CandidateIdSchema, z.literal('none')]),
  copy: z.record(CopySlotIdSchema, z.object({
    offered: z.array(CopyVariantIdSchema),
    show: CopyVariantIdSchema,
    pinned: z.boolean().optional(),
    reason: z.string().min(1),
  })).optional(),
  pinned: z.boolean().optional(),
  reason: z.string(),
});
export type TableZone = z.infer<typeof TableZoneSchema>;

export const TableRowSchema = z.object({
  zones: z.record(ZoneIdSchema, TableZoneSchema),
  order: z.array(ZoneIdSchema).optional(),
});
export type TableRow = z.infer<typeof TableRowSchema>;

const LayoutTableDraftObjectSchema = z.object({
  clientId: z.string(),
  tableVersion: z.string(),
  builtFrom: z.object({
    manifestVersion: z.string(),
    configVersion: z.string(),
    catalogSnapshot: z.string(),
    provider: z.object({ id: z.string(), version: z.string() }),
    approvedCopySet: z.string(),
  }),
  review: z.object({ by: z.string(), at: z.string() }).nullable(),
  rows: z.record(PageTypeIdSchema, z.record(IntentStateIdSchema, TableRowSchema)),
  productOrder: z.record(CategoryIdSchema, z.record(IntentStateIdSchema, z.array(ProductIdSchema))),
  zoneTests: z.array(ZoneTestDefSchema),
});

type LayoutTableDraftObject = z.infer<typeof LayoutTableDraftObjectSchema>;

function validateLayoutTableDraft(table: LayoutTableDraftObject, ctx: z.RefinementCtx): void {
  const testIds = new Set<string>();
  for (const test of table.zoneTests) {
    if (testIds.has(test.testId)) {
      ctx.addIssue({ code: 'custom', path: ['zoneTests'], message: 'zone test IDs must be unique within a table' });
    }
    testIds.add(test.testId);
    for (const [state, treatment] of Object.entries(test.treatmentByState)) {
      const row = table.rows[test.pageType]?.[state];
      const zone = row?.zones[test.zoneId];
      if (!row) {
        ctx.addIssue({ code: 'custom', path: ['zoneTests', test.testId, 'treatmentByState', state], message: 'a zone test treatment state must have a table row' });
      } else if (!zone) {
        ctx.addIssue({ code: 'custom', path: ['zoneTests', test.testId, 'zoneId'], message: 'a zone test must reference a zone in every treated row' });
      } else if (!zone.offered.includes(treatment)) {
        ctx.addIssue({ code: 'custom', path: ['zoneTests', test.testId, 'treatmentByState', state], message: 'a zone test treatment must be offered by its row zone' });
      }
    }
  }
  for (const [pageType, states] of Object.entries(table.rows)) {
    for (const [state, row] of Object.entries(states)) {
      for (const [zoneId, zone] of Object.entries(row.zones)) {
        if (zone.pinned && zone.offered.length !== 1) {
          ctx.addIssue({ code: 'custom', path: ['rows', pageType, state, 'zones', zoneId], message: 'a pinned zone must offer exactly one candidate' });
        }
        if (zone.pinned && !zone.reason.toLowerCase().includes('pinned')) {
          ctx.addIssue({ code: 'custom', path: ['rows', pageType, state, 'zones', zoneId, 'reason'], message: 'a pinned zone reason must say pinned' });
        }
      }
    }
  }
}

export const LayoutTableDraftSchema = LayoutTableDraftObjectSchema.superRefine(validateLayoutTableDraft);
export type LayoutTableDraft = z.infer<typeof LayoutTableDraftSchema>;

export const LayoutTableSchema = z.object({
  ...LayoutTableDraftObjectSchema.shape,
  contentHash: z.string(),
  validation: z.object({
    structural: z.object({ passedAt: z.string(), reportRef: z.string() }),
    rendered: z.object({ passedAt: z.string(), renderedLayouts: z.number().int().nonnegative(), reportRef: z.string() }).nullable(),
  }),
}).superRefine(validateLayoutTableDraft);
export type LayoutTable = z.infer<typeof LayoutTableSchema>;

export const ActiveZoneTestSchema = z.object({
  runId: z.string(),
  testId: z.string(),
  definitionHash: z.string(),
});
export type ActiveZoneTest = z.infer<typeof ActiveZoneTestSchema>;

export const ProgramRunPointerSchema = z.object({
  runId: z.string().min(1),
  holdoutShare: z.number().gt(0).lt(1),
}).strict();
export type ProgramRunPointer = z.infer<typeof ProgramRunPointerSchema>;

export const PointerPublicationIdentitySchema = z.object({
  publicationId: z.uuid(),
  rawSourceSha256: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();
export type PointerPublicationIdentity = z.infer<typeof PointerPublicationIdentitySchema>;

export const PointerSchema = z.object({
  clientId: z.string(),
  tableVersion: z.string().nullable(),
  generation: z.number().int().nonnegative(),
  program: z.enum(['on', 'off']),
  // Pointers written before program runs existed omit this field. They remain readable as no run.
  programRun: ProgramRunPointerSchema.nullable().default(null),
  // Pointers serialized before exact publication identity omit this field.
  // Every newly applied publication supplies it; legacy absence is never new-publication authority.
  publication: PointerPublicationIdentitySchema.nullable().optional(),
  zones: z.record(z.string(), z.enum(['off', 'current'])),
  zoneTests: z.array(ActiveZoneTestSchema),
  updatedAt: z.string(),
  updatedBy: z.string(),
  snapshotId: z.string(),
});
export type Pointer = z.infer<typeof PointerSchema>;

export const ZoneTestRunSchema = z.object({
  runId: z.string(),
  clientId: z.string(),
  testId: z.string(),
  definitionHash: z.string(),
  armHashes: z.record(IntentStateIdSchema, z.object({ candidate: z.string(), default: z.string() })),
  saltRef: z.string(),
  startedAt: z.string(),
  horizon: z.string(),
  status: z.enum(['running', 'read', 'aborted']),
  /** Present for protected R5 admissions; absent legacy rows remain readable only. */
  admission: z.object({
    tableVersion: z.string(),
    contentHash: z.string(),
    programRunId: z.string(),
    pageType: z.string(),
    zoneId: z.string(),
    treatmentByState: z.record(IntentStateIdSchema, CandidateIdSchema),
    sampleCheckId: z.string(),
    sampleDigest: z.string().regex(/^[0-9a-f]{64}$/),
    alpha: z.number().gt(0).lt(1),
    plannedZoneTests: z.number().int().positive(),
    allocation: z.literal(0.5),
    conversionWindowDays: z.number().int().nonnegative(),
    refundWindowDays: z.number().int().nonnegative(),
    admittedBy: z.string(),
    admittedSessionId: z.string(),
  }).strict().optional(),
});
export type ZoneTestRun = z.infer<typeof ZoneTestRunSchema>;
