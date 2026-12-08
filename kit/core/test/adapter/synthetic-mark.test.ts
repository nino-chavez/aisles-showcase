import { describe, expect, it } from 'vitest';

import { signSyntheticMark, verifySyntheticMark } from '../../src/adapter/synthetic-mark.js';

const now = 1_790_000_000_000;
const options = { clientId: 'client-a', keys: { release: 'release-secret' }, now };

describe('synthetic traffic marks', () => {
  it('accepts a valid signed header', async () => {
    const header = await signSyntheticMark({ clientId: 'client-a', keyId: 'release', secret: 'release-secret', now });
    await expect(verifySyntheticMark(header, options)).resolves.toBe(true);
  });

  it('refuses a bad signature, unknown key, out-of-window time, another client, and malformed input', async () => {
    const valid = await signSyntheticMark({ clientId: 'client-a', keyId: 'release', secret: 'release-secret', now });
    const badSignature = `${valid.slice(0, -1)}${valid.endsWith('A') ? 'B' : 'A'}`;
    const early = await signSyntheticMark({ clientId: 'client-a', keyId: 'release', secret: 'release-secret', now: now - 301_000 });
    const late = await signSyntheticMark({ clientId: 'client-a', keyId: 'release', secret: 'release-secret', now: now + 301_000 });
    const otherClient = await signSyntheticMark({ clientId: 'client-b', keyId: 'release', secret: 'release-secret', now });
    for (const header of [badSignature, valid.replace('release.', 'unknown.'), early, late, otherClient, '', 'release.1', 'release.nope.signature', 'release.1.not+base64', null]) {
      await expect(verifySyntheticMark(header, options)).resolves.toBe(false);
    }
  });
});
