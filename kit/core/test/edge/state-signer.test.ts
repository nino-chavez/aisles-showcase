import { describe, expect, it } from 'vitest';

import { createSignedStateVerifier, type SignedState } from '../../src/adapter/signed-state.js';
import { createStateSigner, type StateSigningKey } from '../../src/edge/state-signer.js';

const NOW = 1_790_000_000_000;
const state: SignedState = {
  clientId: 'client',
  sessionId: 'session',
  state: 'deciding',
  p: 0.9,
  configVersion: '1',
  providerVersion: '1',
  traffic: 'shopper',
  iat: 1,
  exp: 1_790_001_000,
};

async function key(kid: string): Promise<StateSigningKey> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  ) as CryptoKeyPair;
  return { kid, privateJwk: await crypto.subtle.exportKey('jwk', pair.privateKey) };
}

function verifier(jwks: () => { keys: JsonWebKey[] }) {
  return createSignedStateVerifier({
    jwksUrl: 'jwks',
    refreshMs: 0,
    now: () => NOW,
    fetchJwks: async () => jwks(),
  });
}

describe('state signer', () => {
  it('signs a state that the adapter verifies against its JWKS', async () => {
    const signingKey = await key('key-1');
    const signer = createStateSigner({ keys: [signingKey], activeKid: 'key-1' });

    await expect(verifier(signer.jwks).verify(await signer.sign(state), state.clientId, state.sessionId))
      .resolves.toEqual(state);
  });

  it('keeps old and new states verifiable while both rotation keys are listed', async () => {
    const oldKey = await key('key-old');
    const newKey = await key('key-new');
    const oldSigner = createStateSigner({ keys: [oldKey, newKey], activeKid: oldKey.kid });
    const oldToken = await oldSigner.sign(state);
    const newSigner = createStateSigner({ keys: [oldKey, newKey], activeKid: newKey.kid });
    const newToken = await newSigner.sign(state);
    const signedStateVerifier = verifier(newSigner.jwks);

    await expect(signedStateVerifier.verify(oldToken, state.clientId, state.sessionId)).resolves.toEqual(state);
    await expect(signedStateVerifier.verify(newToken, state.clientId, state.sessionId)).resolves.toEqual(state);
  });

  it('refuses an old state after its key is dropped from the JWKS', async () => {
    const oldKey = await key('key-old');
    const newKey = await key('key-new');
    const oldToken = await createStateSigner({ keys: [oldKey, newKey], activeKid: oldKey.kid }).sign(state);
    const retiredSigner = createStateSigner({ keys: [newKey], activeKid: newKey.kid });

    await expect(verifier(retiredSigner.jwks).verify(oldToken, state.clientId, state.sessionId)).resolves.toBeNull();
  });

  it('publishes only public key material', async () => {
    const signer = createStateSigner({ keys: [await key('key-1')], activeKid: 'key-1' });

    expect(signer.jwks().keys).toEqual([expect.objectContaining({ kid: 'key-1', alg: 'ES256', use: 'sig' })]);
    expect(signer.jwks().keys.every((publicKey) => publicKey.d === undefined)).toBe(true);
  });
});
