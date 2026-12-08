const encoder = new TextEncoder();
const FRACTION_DENOMINATOR = 2 ** 48;

export function decodeAssignmentSalt(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new TypeError('assignment salt must be unpadded base64url');
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  let decoded: string;
  try {
    decoded = atob(base64);
  } catch {
    throw new TypeError('assignment salt must be valid base64url');
  }
  const bytes = Uint8Array.from(decoded, (character) => character.charCodeAt(0));
  if (bytes.byteLength !== 32) throw new TypeError('assignment salt must decode to 32 bytes');
  return bytes;
}

export interface VisitorAssignment {
  group: 'kit' | 'control';
  u: number;
}

export interface Assignment {
  assign(visitorId: string, holdoutShare: number): Promise<VisitorAssignment>;
  hash(identifier: string): Promise<string>;
  zoneTestSalt(runId: string): Promise<Uint8Array>;
  armFor(visitorId: string, runId: string): Promise<'candidate' | 'default'>;
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function arrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return Uint8Array.from(bytes).buffer as ArrayBuffer;
}

async function importHmacKey(salt: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', arrayBuffer(salt), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

async function digest(key: CryptoKey, message: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
}

function fraction(digestBytes: Uint8Array): number {
  if (digestBytes.length < 6) throw new TypeError('HMAC-SHA-256 digest must contain 48 bits');
  const value = digestBytes.slice(0, 6).reduce((number, byte) => number * 256 + byte, 0);
  return value / FRACTION_DENOMINATOR;
}

function assigned(digestBytes: Uint8Array, holdoutShare: number): VisitorAssignment {
  if (!Number.isFinite(holdoutShare) || holdoutShare < 0 || holdoutShare > 1) {
    throw new TypeError('holdoutShare must be between zero and one');
  }
  const u = fraction(digestBytes);
  return { group: u < holdoutShare ? 'control' : 'kit', u };
}

export async function hmacSha256Bytes(salt: Uint8Array, message: string): Promise<Uint8Array> {
  return digest(await importHmacKey(salt), message);
}

/**
 * Hashes a platform's bare cart token with the domain-separated `cart-key:` message prefix.
 * A cart ID containing an access-secret query string is refused before the HMAC key is imported.
 */
export async function hashCartKey(salt: Uint8Array, cartToken: string): Promise<string> {
  if (cartToken.includes('?') || cartToken.includes('key=')) {
    throw new TypeError('cart token must not contain an access secret');
  }
  return base64Url(await hmacSha256Bytes(salt, `cart-key:${cartToken}`));
}

/** Hashes a platform order reference before it reaches the measurement database. */
export async function hashOrderRef(salt: Uint8Array, orderRef: string): Promise<string> {
  return base64Url(await hmacSha256Bytes(salt, `order-ref:${orderRef}`));
}

export async function assignVisitor(salt: Uint8Array, visitorId: string, holdoutShare: number): Promise<VisitorAssignment> {
  return assigned(await hmacSha256Bytes(salt, visitorId), holdoutShare);
}

export async function zoneTestSalt(assignmentSalt: Uint8Array, runId: string): Promise<Uint8Array> {
  return hmacSha256Bytes(assignmentSalt, `zone-test:${runId}`);
}

export async function armFor(assignmentSalt: Uint8Array, visitorId: string, runId: string): Promise<'candidate' | 'default'> {
  return fraction(await hmacSha256Bytes(await zoneTestSalt(assignmentSalt, runId), visitorId)) < 0.5 ? 'candidate' : 'default';
}

export async function createAssignment(assignmentSalt: Uint8Array): Promise<Assignment> {
  const key = await importHmacKey(assignmentSalt);
  return {
    assign: async (visitorId, holdoutShare) => assigned(await digest(key, visitorId), holdoutShare),
    hash: async (identifier) => base64Url(await digest(key, identifier)),
    zoneTestSalt: async (runId) => digest(key, `zone-test:${runId}`),
    armFor: async (visitorId, runId) => fraction(await digest(await importHmacKey(await digest(key, `zone-test:${runId}`)), visitorId)) < 0.5 ? 'candidate' : 'default',
  };
}
