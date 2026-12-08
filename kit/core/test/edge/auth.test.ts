import { describe, expect, it } from 'vitest';

import { buildSignatureBase, contentDigest, hmacSha256 } from '../../src/edge/auth.js';

describe('HTTP message signature primitives', () => {
  it('builds and signs RFC 9421 appendix B.2.5 exactly', async () => {
    const base = buildSignatureBase([
      { name: 'date', value: 'Tue, 20 Apr 2021 02:07:55 GMT' },
      { name: '@authority', value: 'example.com' },
      { name: 'content-type', value: 'application/json' },
    ], { created: 1_618_884_473, keyId: 'test-shared-secret' });

    expect(base).toBe([
      '"date": Tue, 20 Apr 2021 02:07:55 GMT',
      '"@authority": example.com',
      '"content-type": application/json',
      '"@signature-params": ("date" "@authority" "content-type");created=1618884473;keyid="test-shared-secret"',
    ].join('\n'));
    expect(await hmacSha256('uzvJfB4u3N0Jy4T7NZ75MDVcr8zSTInedJtkgcu46YW4XByzNJjxBdtjUkdJPBtbmHhIDi6pcl8jsasjlTMtDQ==', base)).toBe(
      'pxcQw6G3AjtMBQjwo8XzkZf/bws5LelbaMk5rGIGtE8=',
    );
  });

  it('creates the RFC 9530 SHA-256 Content-Digest field value', async () => {
    expect(await contentDigest('{"hello": "world"}\n')).toBe('sha-256=:RK/0qy18MlBSVnWgjwz6lZEWjP/lF5HF9bvEF8FabDg=:');
  });
});
