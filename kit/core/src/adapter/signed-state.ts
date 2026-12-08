import type { IntentStateId } from '../contracts/brand-config.js';
import type { Traffic } from '../contracts/events.js';

const decoder = new TextDecoder();
export interface JsonWebKeySet { keys?: JsonWebKeyWithId[]; }
export type JsonWebKeyWithId = JsonWebKey & { kid?: string };

export interface SignedState {
  clientId: string;
  sessionId: string;
  state: IntentStateId;
  p: number;
  configVersion: string;
  providerVersion: string;
  traffic: Traffic;
  iat: number;
  exp: number;
}

export interface SignedStateVerifier {
  verify(token: string, clientId: string, sessionId: string): Promise<SignedState | null>;
}

export interface SignedStateVerifierOptions {
  jwksUrl: string;
  refreshMs: number;
  now(): number;
  fetchJwks(url: string): Promise<JsonWebKeySet>;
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

function json(value: Uint8Array): unknown | null {
  try { return JSON.parse(decoder.decode(value)); } catch { return null; }
}

function object(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function state(value: unknown, nowSeconds: number, clientId: string, sessionId: string): SignedState | null {
  const payload = object(value);
  if (!payload || payload.clientId !== clientId || payload.sessionId !== sessionId) return null;
  if (typeof payload.state !== 'string' || !/^[a-z0-9-]+$/.test(payload.state)) return null;
  if (typeof payload.p !== 'number' || typeof payload.configVersion !== 'string' || typeof payload.providerVersion !== 'string' || typeof payload.iat !== 'number' || typeof payload.exp !== 'number') return null;
  if (!Number.isSafeInteger(payload.iat) || !Number.isSafeInteger(payload.exp) || payload.exp <= nowSeconds) return null;
  if (payload.traffic !== undefined && payload.traffic !== 'shopper' && payload.traffic !== 'synthetic' && payload.traffic !== 'simulated') return null;
  return { clientId, sessionId, state: payload.state as IntentStateId, p: payload.p, configVersion: payload.configVersion, providerVersion: payload.providerVersion, traffic: payload.traffic === 'synthetic' || payload.traffic === 'simulated' ? payload.traffic : 'shopper', iat: payload.iat, exp: payload.exp };
}

function importPublicKey(key: JsonWebKeyWithId): Promise<CryptoKey> {
  return crypto.subtle.importKey('jwk', key, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
}

export function createSignedStateVerifier(options: SignedStateVerifierOptions): SignedStateVerifier {
  let keys: JsonWebKeySet | null = null;
  let refreshAt = Number.NEGATIVE_INFINITY;
  const currentKeys = async (): Promise<JsonWebKeySet | null> => {
    if (keys !== null && options.now() < refreshAt) return keys;
    try {
      keys = await options.fetchJwks(options.jwksUrl);
      refreshAt = options.now() + options.refreshMs;
      return keys;
    } catch { return null; }
  };
  return {
    async verify(token, clientId, sessionId) {
      const parts = token.split('.');
      if (parts.length !== 3) return null;
      const [encodedHeader, encodedPayload, encodedSignature] = parts;
      if (!encodedHeader || !encodedPayload || !encodedSignature) return null;
      const header = object(json(base64UrlBytes(encodedHeader) ?? new Uint8Array()));
      if (!header || header.alg !== 'ES256' || typeof header.kid !== 'string') return null;
      const jwks = await currentKeys();
      const key = jwks?.keys?.find((candidate) => candidate.kid === header.kid && candidate.kty === 'EC' && candidate.crv === 'P-256');
      const payloadBytes = base64UrlBytes(encodedPayload);
      const signature = base64UrlBytes(encodedSignature);
      if (!key || !payloadBytes || !signature) return null;
      try {
        const verified = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, await importPublicKey(key), signature.buffer as ArrayBuffer, new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`));
        return verified ? state(json(payloadBytes), Math.floor(options.now() / 1_000), clientId, sessionId) : null;
      } catch { return null; }
    },
  };
}
