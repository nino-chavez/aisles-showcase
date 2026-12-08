import { describe, expect, it } from 'vitest';

import { PreviewIndexSchema, copySetKey, manifestKey, previewPrefix } from '../../src/contracts/preview.js';

const index = (path = 'pages/product-detail/comparing/table.html') => ({
  clientId: 'kibble-and-co', tableVersion: 'kibble-draft-2', contentHash: 'hash', renderedAt: '2026-09-28T16:06:10.678Z',
  pages: [{ pageType: 'product-detail', state: 'comparing', arm: 'table', path, zones: { 'related-products': { shown: 'product-related-carousel', copy: { heading: 'product-related-heading-compare-related' }, isDefault: false } } }],
});

describe('preview artifacts', () => {
  it('keys previews by client and table version', () => {
    expect(previewPrefix('kibble-and-co', 'kibble-draft-2')).toBe('clients/kibble-and-co/previews/kibble-draft-2/');
  });

  it('keys table inputs by client and immutable version', () => {
    expect(manifestKey('kibble-and-co', 'kibble-reference-3')).toBe('clients/kibble-and-co/manifests/kibble-reference-3.json');
    expect(copySetKey('kibble-and-co', 'kibble-approved-1')).toBe('clients/kibble-and-co/copy-sets/kibble-approved-1.json');
  });

  it('accepts a page path inside the prefix and refuses one that could leave it', () => {
    expect(PreviewIndexSchema.safeParse(index()).success).toBe(true);
    for (const path of ['../other/table.html', 'pages/../../x/y/z.html', '/pages/a/b/c.html', 'pages/a/b/c.js', 'pages/a/b.html']) {
      expect(PreviewIndexSchema.safeParse(index(path)).success, path).toBe(false);
    }
  });

  it('refuses an index with no pages or extra fields', () => {
    expect(PreviewIndexSchema.safeParse({ ...index(), pages: [] }).success).toBe(false);
    expect(PreviewIndexSchema.safeParse({ ...index(), extra: 1 }).success).toBe(false);
  });
  it('accepts a plain element id as a zone anchor and refuses anything a fragment could not name', () => {
    const withAnchor = (anchor: string) => {
      const value = index();
      (value.pages[0]!.zones['related-products'] as Record<string, unknown>).anchor = anchor;
      return value;
    };
    expect(PreviewIndexSchema.safeParse(withAnchor('aisles-zone-related-products')).success).toBe(true);
    for (const anchor of ['', '#related', 'related products', '1-related', 'a"b']) {
      expect(PreviewIndexSchema.safeParse(withAnchor(anchor)).success, anchor).toBe(false);
    }
  });
});
