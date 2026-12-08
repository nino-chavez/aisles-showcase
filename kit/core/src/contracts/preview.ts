import { z } from 'zod';

import { IntentStateIdSchema } from './brand-config.js';
import { CandidateIdSchema, CopySlotIdSchema, CopyVariantIdSchema, ZoneIdSchema } from './page-manifest.js';

// Preview artifacts (04, "Preview artifacts"; ADR-0015): the pages rendered validation checked, kept under
// clients/<clientId>/previews/<tableVersion>/ for the console's "Preview & explain".

export function previewPrefix(clientId: string, tableVersion: string): string {
  return `clients/${clientId}/previews/${tableVersion}/`;
}

export function manifestKey(clientId: string, manifestVersion: string): string {
  return `clients/${clientId}/manifests/${manifestVersion}.json`;
}

export function copySetKey(clientId: string, approvedCopySet: string): string {
  return `clients/${clientId}/copy-sets/${approvedCopySet}.json`;
}

// A page path is relative to the prefix and stays inside it: pages/<pageType>/<state>/<arm>.html, with no '..'.
const PreviewPagePathSchema = z.string().regex(/^pages\/[^/.][^/]*\/[^/.][^/]*\/[^/.][^/]*\.html$/, 'must be pages/<pageType>/<state>/<arm>.html');

export const PreviewIndexSchema = z.object({
  clientId: z.string().min(1),
  tableVersion: z.string().min(1),
  contentHash: z.string().min(1),
  renderedAt: z.string().min(1),
  pages: z.array(z.object({
    pageType: z.string().min(1),
    state: IntentStateIdSchema,
    arm: z.string().min(1),
    path: PreviewPagePathSchema,
    zones: z.record(ZoneIdSchema, z.object({
      shown: z.union([CandidateIdSchema, z.literal('none')]),
      copy: z.record(CopySlotIdSchema, CopyVariantIdSchema),
      isDefault: z.boolean(),
      // The id of the element where the zone begins in this page, when the host marks one (04, "Preview artifacts").
      // A plain id, so the console can jump its sandboxed frame to it with a #fragment and no script.
      anchor: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]*$/).optional(),
    })),
  })).min(1),
}).strict();
export type PreviewIndex = z.infer<typeof PreviewIndexSchema>;
