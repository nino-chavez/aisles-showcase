const encoder = new TextEncoder();

export const CONTENT_DIGEST_HEADER = 'content-digest';
export const SIGNATURE_INPUT_HEADER = 'signature-input';
export const SIGNATURE_HEADER = 'signature';

export const REPLAY_WINDOW_MS = 5 * 60 * 1_000;
export const MAX_FUTURE_SKEW_MS = REPLAY_WINDOW_MS;

const SIGNATURE_LABEL = 'aisles';
export interface EdgeKey {
  clientId: string;
  secret: string;
}

export type LookupEdgeKey = (keyId: string) => EdgeKey | undefined | Promise<EdgeKey | undefined>;

export type EdgeRequestHeaders = Readonly<Record<
  typeof CONTENT_DIGEST_HEADER | typeof SIGNATURE_INPUT_HEADER | typeof SIGNATURE_HEADER,
  string
>>;

export type EdgeRequestRefusal =
  | 'unknown_key'
  | 'bad_signature'
  | 'bad_signature_input'
  | 'bad_content_digest'
  | 'missing_header'
  | 'stale_timestamp'
  | 'future_timestamp';

export type VerifyEdgeRequestResult =
  | { ok: true; clientId: string; created: number }
  | { ok: false; reason: EdgeRequestRefusal };

export interface SignatureBaseComponent {
  name: string;
  value: string;
}

function arrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return Uint8Array.from(bytes).buffer as ArrayBuffer;
}

function bytesToBase64(bytes: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

function base64ToBytes(value: string): Uint8Array | undefined {
  try {
    const binary = atob(value);
    if (btoa(binary) !== value) return undefined;
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    return undefined;
  }
}

function serializeSfString(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

function parseSfString(value: string): string | undefined {
  const matched = /^"((?:\\["\\]|[^"\\])*)"$/.exec(value);
  if (!matched) return undefined;
  return (matched[1] ?? '').replaceAll(/\\(["\\])/g, '$1');
}

function validCreated(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function signatureParams(components: readonly SignatureBaseComponent[], created: number, keyId: string): string {
  return `(${components.map(({ name }) => serializeSfString(name)).join(' ')});created=${created};keyid=${serializeSfString(keyId)}`;
}

export function buildSignatureBase(
  components: readonly SignatureBaseComponent[],
  { created, keyId }: { created: number; keyId: string },
): string {
  if (!validCreated(created)) throw new TypeError('created must be a non-negative Unix second');
  return [
    ...components.map(({ name, value }) => `${serializeSfString(name)}: ${value}`),
    `"@signature-params": ${signatureParams(components, created, keyId)}`,
  ].join('\n');
}

async function importHmacKey(secret: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', arrayBuffer(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function signHmac(secret: string, base: string): Promise<string> {
  const signature = await crypto.subtle.sign('HMAC', await importHmacKey(encoder.encode(secret)), encoder.encode(base));
  return bytesToBase64(signature);
}

export async function hmacSha256(base64Secret: string, base: string): Promise<string> {
  const secret = base64ToBytes(base64Secret);
  if (!secret) throw new TypeError('secret must be canonical base64');
  const signature = await crypto.subtle.sign('HMAC', await importHmacKey(secret), encoder.encode(base));
  return bytesToBase64(signature);
}

export async function contentDigest(body: string | Uint8Array): Promise<string> {
  const bytes = typeof body === 'string' ? encoder.encode(body) : body;
  return `sha-256=:${bytesToBase64(await crypto.subtle.digest('SHA-256', arrayBuffer(bytes)))}:`;
}

function requestComponents(method: string, path: string, query: string, digest: string): SignatureBaseComponent[] {
  return [
    { name: '@method', value: method.toUpperCase() },
    { name: '@path', value: path },
    { name: '@query', value: query },
    { name: CONTENT_DIGEST_HEADER, value: digest },
  ];
}

function targetComponents(request: Request, digest: string): SignatureBaseComponent[] {
  const target = new URL(request.url);
  return requestComponents(request.method, target.pathname, target.search || '?', digest);
}

function parseSignatureInput(value: string): { created: number; keyId: string } | undefined {
  const matched = /^aisles=\("@method" "@path" "@query" "content-digest"\);created=(\d+);keyid=("(?:\\["\\]|[^"\\])*")$/.exec(value);
  if (!matched) return undefined;
  const created = Number(matched[1] ?? Number.NaN);
  const keyId = parseSfString(matched[2] ?? '');
  return validCreated(created) && keyId !== undefined ? { created, keyId } : undefined;
}

function parseSignature(value: string): Uint8Array | undefined {
  const matched = /^aisles=:([A-Za-z0-9+/]+={0,2}):$/.exec(value);
  return matched ? base64ToBytes(matched[1] ?? '') : undefined;
}

function hasValidContentDigest(value: string): boolean {
  return /^sha-256=:[A-Za-z0-9+/]+={0,2}:$/.test(value) && base64ToBytes(value.slice('sha-256=:'.length, -1)) !== undefined;
}

export async function signEdgeRequest({
  method,
  path,
  created,
  body,
  keyId,
  secret,
}: {
  method: string;
  path: string;
  created: number;
  body: string;
  keyId: string;
  secret: string;
}): Promise<EdgeRequestHeaders> {
  const target = new URL(path, 'https://kit.invalid');
  const digest = await contentDigest(body);
  const components = requestComponents(method, target.pathname, target.search || '?', digest);
  const base = buildSignatureBase(components, { created, keyId });
  return {
    [CONTENT_DIGEST_HEADER]: digest,
    [SIGNATURE_INPUT_HEADER]: `${SIGNATURE_LABEL}=${signatureParams(components, created, keyId)}`,
    [SIGNATURE_HEADER]: `${SIGNATURE_LABEL}=:${await signHmac(secret, base)}:`,
  };
}

export async function verifyEdgeRequest(
  request: Request,
  lookupKey: LookupEdgeKey,
  now: number,
): Promise<VerifyEdgeRequestResult> {
  const contentDigestHeader = request.headers.get(CONTENT_DIGEST_HEADER);
  const signatureInputHeader = request.headers.get(SIGNATURE_INPUT_HEADER);
  const signatureHeader = request.headers.get(SIGNATURE_HEADER);
  if (!contentDigestHeader || !signatureInputHeader || !signatureHeader) return { ok: false, reason: 'missing_header' };
  if (!hasValidContentDigest(contentDigestHeader)) return { ok: false, reason: 'bad_content_digest' };

  const input = parseSignatureInput(signatureInputHeader);
  if (!input) return { ok: false, reason: 'bad_signature_input' };
  const createdAt = input.created * 1_000;
  if (now - createdAt > REPLAY_WINDOW_MS) return { ok: false, reason: 'stale_timestamp' };
  if (createdAt - now > MAX_FUTURE_SKEW_MS) return { ok: false, reason: 'future_timestamp' };

  const key = await lookupKey(input.keyId);
  if (!key) return { ok: false, reason: 'unknown_key' };

  const signature = parseSignature(signatureHeader);
  if (!signature) return { ok: false, reason: 'bad_signature' };

  const body = new Uint8Array(await request.clone().arrayBuffer());
  if (await contentDigest(body) !== contentDigestHeader) return { ok: false, reason: 'bad_content_digest' };

  const base = buildSignatureBase(targetComponents(request, contentDigestHeader), input);
  const verified = await crypto.subtle.verify(
    'HMAC',
    await importHmacKey(encoder.encode(key.secret)),
    arrayBuffer(signature),
    encoder.encode(base),
  );
  return verified ? { ok: true, clientId: key.clientId, created: input.created } : { ok: false, reason: 'bad_signature' };
}
