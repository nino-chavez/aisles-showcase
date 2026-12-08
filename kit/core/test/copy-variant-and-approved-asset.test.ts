import { describe, expect, it } from 'vitest';

import { ApprovedAssetSchema, ApprovedCopySetSchema, CopyVariantSchema } from '../src/contracts/copy-variant-and-approved-asset.js';

const approval = { by: 'synthetic-approver', at: '2026-09-26', reviewBy: '2026-12-01' };
const validVariant = {
  id: 'headline-a', clientId: 'synthetic-client', slot: { pageType: 'home', zoneId: 'hero', slotId: 'headline' }, locale: 'en-US', text: 'Synthetic approved copy.', tags: [], dependsOn: [{ policy: 'returns', revision: '1' }], status: 'approved', drafted: { by: 'synthetic-drafter', at: '2026-09-26' }, approval,
};
const validAsset = { id: 'asset-a', clientId: 'synthetic-client', url: 'https://assets.example/synthetic.jpg', tags: [], status: 'approved', approval };

describe('copy and asset schemas', () => {
  it('parse valid synthetic approved content', () => {
    expect(CopyVariantSchema.safeParse(validVariant).success).toBe(true);
    expect(ApprovedAssetSchema.safeParse(validAsset).success).toBe(true);
  });

  it('rejects an approved copy variant without an approval', () => {
    expect(CopyVariantSchema.safeParse({ ...validVariant, approval: null }).success).toBe(false);
  });

  it('rejects an approved asset without an approval', () => {
    expect(ApprovedAssetSchema.safeParse({ ...validAsset, approval: null }).success).toBe(false);
  });

  it.each([
    ['a variant for another client', { ...validVariant, clientId: 'other-client' }],
    ['a variant that is not approved', { ...validVariant, status: 'draft', approval: null }],
  ])('rejects an approved copy set containing %s', (_case, variant) => {
    expect(ApprovedCopySetSchema.safeParse({ clientId: 'synthetic-client', approvedCopySet: 'synthetic-approved-1', variants: [variant] }).success).toBe(false);
  });

  it('rejects extra fields on an approved copy set', () => {
    expect(ApprovedCopySetSchema.safeParse({ clientId: 'synthetic-client', approvedCopySet: 'synthetic-approved-1', variants: [validVariant], extra: true }).success).toBe(false);
  });
});
