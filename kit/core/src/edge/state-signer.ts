import type { SignedState } from '../adapter/signed-state.js';

const encoder = new TextEncoder();

export interface StateSigningKey {
  kid: string;
  privateJwk: JsonWebKey;
}

export type PublicStateSigningJwk = JsonWebKey & {
  kid: string;
  alg: 'ES256';
  use: 'sig';
};

export interface StateSigner {
  sign(state: SignedState): Promise<string>;
  jwks(): { keys: PublicStateSigningJwk[] };
}

function base64Url(value: Uint8Array): string {
  return btoa(String.fromCharCode(...value))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

function publicJwk({ kid, privateJwk }: StateSigningKey): PublicStateSigningJwk {
  return {
    kty: privateJwk.kty,
    crv: privateJwk.crv,
    x: privateJwk.x,
    y: privateJwk.y,
    kid,
    alg: 'ES256',
    use: 'sig',
  };
}

async function importPrivateKey(privateJwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'jwk',
    privateJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
}

export function createStateSigner({
  keys,
  activeKid,
}: {
  keys: readonly StateSigningKey[];
  activeKid: string;
}): StateSigner {
  const activeKey = keys.find((key) => key.kid === activeKid);
  if (!activeKey) throw new TypeError('activeKid must name a signing key');

  return {
    async sign(state) {
      const header = base64Url(encoder.encode(JSON.stringify({ alg: 'ES256', kid: activeKey.kid })));
      const payload = base64Url(encoder.encode(JSON.stringify(state)));
      const signingInput = `${header}.${payload}`;
      const signature = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        await importPrivateKey(activeKey.privateJwk),
        encoder.encode(signingInput),
      );
      return `${signingInput}.${base64Url(new Uint8Array(signature))}`;
    },
    jwks() {
      return { keys: keys.map(publicJwk) };
    },
  };
}
