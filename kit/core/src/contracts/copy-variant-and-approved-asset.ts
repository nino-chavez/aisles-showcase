import { z } from 'zod';

import { AssetIdSchema, CandidateTagSchema, CopySlotIdSchema, CopyVariantIdSchema, ZoneIdSchema } from './page-manifest.js';

export const ApprovalSchema = z.object({ by: z.string(), at: z.string(), reviewBy: z.string() });
export type Approval = z.infer<typeof ApprovalSchema>;
const ContentStatusSchema = z.enum(['draft', 'approved', 'rejected', 'expired', 'retired']);

export const CopyVariantSchema = z.object({
  id: CopyVariantIdSchema,
  clientId: z.string(),
  slot: z.object({ pageType: z.string(), zoneId: ZoneIdSchema, slotId: CopySlotIdSchema }),
  locale: z.string(),
  text: z.string(),
  tags: z.array(CandidateTagSchema),
  dependsOn: z.array(z.object({ policy: z.string(), revision: z.string() })),
  status: ContentStatusSchema,
  drafted: z.object({ by: z.string(), at: z.string(), assistedBy: z.object({ model: z.string() }).optional() }),
  approval: ApprovalSchema.nullable(),
}).superRefine((variant, ctx) => {
  if (variant.status === 'approved' && variant.approval === null) {
    ctx.addIssue({ code: 'custom', path: ['approval'], message: 'an approved copy variant requires approval' });
  }
});
export type CopyVariant = z.infer<typeof CopyVariantSchema>;

export const ApprovedCopySetSchema = z.object({
  clientId: z.string(),
  approvedCopySet: z.string(),
  variants: z.array(CopyVariantSchema),
}).strict().superRefine((copySet, ctx) => {
  for (const [index, variant] of copySet.variants.entries()) {
    if (variant.clientId !== copySet.clientId) {
      ctx.addIssue({ code: 'custom', path: ['variants', index, 'clientId'], message: 'every copy variant must belong to the copy set client' });
    }
    if (variant.status !== 'approved') {
      ctx.addIssue({ code: 'custom', path: ['variants', index, 'status'], message: 'an approved copy set may contain only approved variants' });
    }
  }
});
export type ApprovedCopySet = z.infer<typeof ApprovedCopySetSchema>;

export const ApprovedAssetSchema = z.object({
  id: AssetIdSchema,
  clientId: z.string(),
  url: z.string(),
  tags: z.array(CandidateTagSchema),
  status: ContentStatusSchema,
  approval: ApprovalSchema.nullable(),
}).superRefine((asset, ctx) => {
  if (asset.status === 'approved' && asset.approval === null) {
    ctx.addIssue({ code: 'custom', path: ['approval'], message: 'an approved asset requires approval' });
  }
});
export type ApprovedAsset = z.infer<typeof ApprovedAssetSchema>;
