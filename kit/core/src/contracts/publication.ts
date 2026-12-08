import { z } from 'zod';

import { PointerSchema } from './layout-table-and-pointer.js';

export const PublicationSha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
export const PublicationIdentifierSchema = z.string().min(1).max(128)
  .refine((value) => value.trim() === value, 'identifier must not have surrounding whitespace')
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), 'identifier must not contain control characters')
  .refine((value) => value !== '__proto__' && value !== 'prototype' && value !== 'constructor', 'reserved identifier');
export const PublicationClientIdSchema = PublicationIdentifierSchema.refine(
  (value) => !value.includes('/') && !value.includes('\\'),
  'invalid client key',
);
export const PublicationTableVersionSchema = PublicationIdentifierSchema.refine(
  (value) => !value.includes('/') && !value.includes('\\'),
  'invalid table version',
);

const PublicationSourceIdentityObjectSchema = z.object({
  clientId: PublicationClientIdSchema,
  compileJobId: z.uuid(),
  tableVersion: PublicationTableVersionSchema,
  contentHash: PublicationSha256Schema,
  sourceDigest: PublicationSha256Schema,
  artifactKey: z.string().min(1).max(1024),
  rawSourceSha256: PublicationSha256Schema,
}).strict();

/** The logical compiled source plus the exact immutable serialized bytes. */
export const PublicationSourceIdentitySchema = PublicationSourceIdentityObjectSchema.superRefine((source, ctx) => {
  if (source.artifactKey !== `clients/${source.clientId}/drafts/${source.tableVersion}.json`) {
    ctx.addIssue({ code: 'custom', path: ['artifactKey'], message: 'artifact key must name the exact client draft' });
  }
});
export type PublicationSourceIdentity = z.infer<typeof PublicationSourceIdentitySchema>;

/** A terminal passed render of one exact source. The render request ID is the existing job ID. */
export const PassedRenderIdentitySchema = z.object({
  source: PublicationSourceIdentitySchema,
  renderRequestId: z.uuid(),
  evidenceDigest: PublicationSha256Schema,
}).strict();
export type PassedRenderIdentity = z.infer<typeof PassedRenderIdentitySchema>;

export const FullRenderReviewAttestationSchema = z.object({
  scope: z.literal('entire-exact-render-bundle'),
  accepted: z.literal(true),
}).strict();
export type FullRenderReviewAttestation = z.infer<typeof FullRenderReviewAttestationSchema>;

/** Browser-owned intent only. Reviewer identity, role, time, and evidence prefixes are not accepted here. */
export const PublicationReviewRequestSchema = z.object({
  requestId: PublicationIdentifierSchema,
  render: PassedRenderIdentitySchema,
  attestation: FullRenderReviewAttestationSchema,
}).strict();
export type PublicationReviewRequest = z.infer<typeof PublicationReviewRequestSchema>;

/** Immutable review facts minted and recorded by the protected Console boundary. */
export const PublicationReviewSchema = z.object({
  reviewId: z.uuid(),
  requestId: PublicationIdentifierSchema,
  render: PassedRenderIdentitySchema,
  reviewerUserId: PublicationIdentifierSchema,
  reviewerSessionId: PublicationIdentifierSchema,
  reviewedAt: z.iso.datetime({ offset: true }),
  attestation: FullRenderReviewAttestationSchema,
}).strict();
export type PublicationReview = z.infer<typeof PublicationReviewSchema>;

const PublicationReceiptBaseSchema = z.object({
  publicationId: z.uuid(),
  requestId: PublicationIdentifierSchema,
  review: PublicationReviewSchema,
  publisherUserId: PublicationIdentifierSchema,
  publisherSessionId: PublicationIdentifierSchema,
  fromPointer: PointerSchema.nullable(),
  toPointer: PointerSchema,
  requestResult: z.object({ outcome: z.literal('applied') }).strict(),
  appliedAt: z.iso.datetime({ offset: true }),
}).strict();

/** One immutable applied publish or rollback transition. Refused attempts remain request/audit results, not publications. */
export const PublicationReceiptSchema = z.discriminatedUnion('action', [
  PublicationReceiptBaseSchema.extend({
    action: z.literal('publish'),
    targetPublicationId: z.null(),
  }).strict(),
  PublicationReceiptBaseSchema.extend({
    action: z.literal('rollback'),
    targetPublicationId: z.uuid(),
  }).strict(),
]).superRefine((receipt, ctx) => {
  const source = receipt.review.render.source;
  const publication = receipt.toPointer.publication;
  if (receipt.toPointer.clientId !== source.clientId || receipt.toPointer.tableVersion !== source.tableVersion) {
    ctx.addIssue({ code: 'custom', path: ['toPointer'], message: 'applied pointer must name the reviewed source' });
  }
  if (!publication || publication.publicationId !== receipt.publicationId
    || publication.rawSourceSha256 !== source.rawSourceSha256) {
    ctx.addIssue({ code: 'custom', path: ['toPointer', 'publication'], message: 'applied pointer must carry the receipt and exact source-byte identity' });
  }
});
export type PublicationReceipt = z.infer<typeof PublicationReceiptSchema>;

/** Safe navigation facts projected from an immutable applied receipt, without session identifiers. */
export const AppliedPublicationSummarySchema = z.object({
  publicationId: z.uuid(), previousPublicationId: z.uuid().nullable(),
  reviewId: z.uuid(), renderRequestId: z.uuid(), action: z.enum(['publish', 'rollback']),
}).strict();
export type AppliedPublicationSummary = z.infer<typeof AppliedPublicationSummarySchema>;


export function samePublicationSource(left: PublicationSourceIdentity, right: PublicationSourceIdentity): boolean {
  return left.clientId === right.clientId
    && left.compileJobId === right.compileJobId
    && left.tableVersion === right.tableVersion
    && left.contentHash === right.contentHash
    && left.sourceDigest === right.sourceDigest
    && left.artifactKey === right.artifactKey
    && left.rawSourceSha256 === right.rawSourceSha256;
}

export function reviewQualifiesRender(review: PublicationReview, render: PassedRenderIdentity): boolean {
  return samePublicationSource(review.render.source, render.source)
    && review.render.renderRequestId === render.renderRequestId
    && review.render.evidenceDigest === render.evidenceDigest;
}
