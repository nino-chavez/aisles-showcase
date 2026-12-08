import { LayoutTableSchema, type LayoutTable } from '../contracts/layout-table-and-pointer.js';

export const PUBLISHED_TABLE_READ_LIMITS = { bytes: 2_000_000, timeoutMs: 5_000 } as const;

export interface PublishedObject {
  size: number;
  body: ReadableStream<Uint8Array>;
}

export interface PublishedBucket {
  get(key: string): Promise<PublishedObject | null>;
}

export interface PublishedCache {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

export type ExactPublishedTableResult =
  | { ok: true; bytes: Uint8Array; serialized: string; table: LayoutTable; repairedCache: boolean }
  | { ok: false; reason: 'missing' | 'unavailable' | 'invalid' };

export function publishedTableKey(clientId: string, tableVersion: string): string {
  return `clients/${clientId}/tables/${tableVersion}.json`;
}

export async function sha256Bytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The one exact-byte and logical-identity check for every new published-table read. */
export async function verifyPublishedTableBytes(
  bytes: Uint8Array,
  expected: { clientId: string; tableVersion: string; rawSourceSha256: string },
): Promise<{ serialized: string; table: LayoutTable } | null> {
  if (await sha256Bytes(bytes) !== expected.rawSourceSha256) return null;
  try {
    const serialized = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const table = LayoutTableSchema.parse(JSON.parse(serialized));
    return table.clientId === expected.clientId && table.tableVersion === expected.tableVersion
      ? { serialized, table } : null;
  } catch {
    return null;
  }
}

export async function readBoundedObject(bucket: PublishedBucket, key: string, timeoutMs: number = PUBLISHED_TABLE_READ_LIMITS.timeoutMs): Promise<ExactPublishedTableResult | { ok: true; bytes: Uint8Array }> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const deadline = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true });
  });
  try {
    const object = await Promise.race([bucket.get(key), deadline]);
    if (object === null) return { ok: false, reason: 'missing' };
    if (!Number.isSafeInteger(object.size) || object.size <= 0 || object.size > PUBLISHED_TABLE_READ_LIMITS.bytes) {
      void object.body.cancel().catch(() => {});
      return { ok: false, reason: 'invalid' };
    }
    reader = object.body.getReader();
    const bytes = new Uint8Array(object.size);
    let offset = 0;
    while (offset < bytes.length) {
      const part = await Promise.race([reader.read(), deadline]);
      if (part.done || !(part.value instanceof Uint8Array) || part.value.byteLength === 0
        || part.value.byteLength > bytes.length - offset) return { ok: false, reason: 'invalid' };
      bytes.set(part.value, offset);
      offset += part.value.byteLength;
    }
    const end = await Promise.race([reader.read(), deadline]);
    if (!end.done) return { ok: false, reason: 'invalid' };
    return { ok: true, bytes };
  } catch {
    return { ok: false, reason: 'unavailable' };
  } finally {
    clearTimeout(timer);
    if (reader) {
      void reader.cancel().catch(() => {});
      try { reader.releaseLock(); }
      catch { /* a timed-out pending read settles through cancel */ }
    }
  }
}

/** R2 is authoritative. KV is usable only when its exact UTF-8 bytes carry the pointer hash. */
export async function readExactPublishedTable(
  bucket: PublishedBucket,
  cache: PublishedCache,
  expected: { clientId: string; tableVersion: string; rawSourceSha256: string },
  options: { repairCache?: boolean; timeoutMs?: number } = {},
): Promise<ExactPublishedTableResult> {
  const key = publishedTableKey(expected.clientId, expected.tableVersion);
  const authoritative = await readBoundedObject(bucket, key, options.timeoutMs ?? PUBLISHED_TABLE_READ_LIMITS.timeoutMs);
  if (!authoritative.ok) return authoritative;
  const verified = await verifyPublishedTableBytes(authoritative.bytes, expected);
  if (verified === null) return { ok: false, reason: 'invalid' };
  const { serialized, table } = verified;

  let cached: string | null;
  try { cached = await cache.get(key); }
  catch { cached = null; }
  const cacheMatches = cached !== null
    && new TextEncoder().encode(cached).byteLength <= PUBLISHED_TABLE_READ_LIMITS.bytes
    && await sha256Bytes(new TextEncoder().encode(cached)) === expected.rawSourceSha256;
  let repairedCache = false;
  if (!cacheMatches && options.repairCache !== false) {
    try { await cache.put(key, serialized); repairedCache = true; }
    catch { /* cache repair is optional; R2 remains authoritative */ }
  }
  return { ok: true, bytes: authoritative.bytes, serialized, table, repairedCache };
}
