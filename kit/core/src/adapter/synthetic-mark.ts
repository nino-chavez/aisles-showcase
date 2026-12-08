export interface SyntheticMarkOptions {
  clientId: string;
  keys: Record<string, string>;
  now: number;
}

export interface SyntheticMarkSigner {
  clientId: string;
  keyId: string;
  secret: string;
  now: number;
}

const encoder = new TextEncoder();

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function base64UrlBytes(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const padded = value.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
    return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}

async function hmac(secret: string, message: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function signSyntheticMark({ clientId, keyId, secret, now }: SyntheticMarkSigner): Promise<string> {
  const unixSeconds = Math.floor(now / 1_000);
  const message = `synthetic:${clientId}:${unixSeconds}`;
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', await hmac(secret, message), encoder.encode(message)));
  return `${keyId}.${unixSeconds}.${base64Url(signature)}`;
}

export async function verifySyntheticMark(header: string | null, { clientId, keys, now }: SyntheticMarkOptions): Promise<boolean> {
  if (header === null) return false;
  const parts = header.split('.');
  if (parts.length !== 3) return false;
  const [keyId, timestamp, encodedSignature] = parts;
  if (!keyId || !/^[A-Za-z0-9_-]+$/.test(keyId) || !timestamp || !/^(?:0|[1-9][0-9]*)$/.test(timestamp) || !encodedSignature) return false;
  const secret = keys[keyId];
  const unixSeconds = Number(timestamp);
  const signature = base64UrlBytes(encodedSignature);
  if (!secret || !Number.isSafeInteger(unixSeconds) || !signature || Math.abs(Math.floor(now / 1_000) - unixSeconds) > 300) return false;
  const message = `synthetic:${clientId}:${unixSeconds}`;
  try {
    // Web Crypto performs the HMAC comparison without exposing an early-exit comparison to this runtime.
    return await crypto.subtle.verify('HMAC', await hmac(secret, message), signature.buffer as ArrayBuffer, encoder.encode(message));
  } catch {
    return false;
  }
}
