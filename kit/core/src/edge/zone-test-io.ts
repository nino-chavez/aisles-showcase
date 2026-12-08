const decoder = new TextDecoder('utf-8', { fatal: true });

/** Technical limits for the small immutable R5 receipts, never product policy. */
export const ZONE_TEST_IO_LIMITS = {
  bytes: 65_536,
  chunks: 256,
  timeoutMs: 5_000,
  concurrent: 4,
} as const;

export type ZoneTestObject = { size: number; body: ReadableStream<Uint8Array> };
export type ZoneTestBucket = { get(key: string): Promise<ZoneTestObject | null> };

function expired(signal: AbortSignal): boolean { return signal.aborted; }

/**
 * Reads an exact, small R2 object without calling text(). The reader is
 * cancelled even when a deadline wins, so a late body cannot keep streaming.
 */
export async function readBoundedZoneTestObject(bucket: ZoneTestBucket, key: string, signal: AbortSignal): Promise<string | null> {
  let object: ZoneTestObject | null = null;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let cancellation: Promise<unknown> | undefined;
  const cancel = () => {
    if (reader) cancellation ??= reader.cancel().catch(() => {});
    else if (object) cancellation ??= object.body.cancel().catch(() => {});
  };
  try {
    if (expired(signal)) return null;
    // A get that resolves after the caller timed out still owns a body. Cancel
    // that late body before allowing its promise to disappear.
    const pending = bucket.get(key);
    const late = pending.then(value => {
      if (signal.aborted && value) void value.body.cancel().catch(() => {});
      return value;
    });
    object = await Promise.race([
      late,
      new Promise<null>((resolve) => signal.addEventListener('abort', () => resolve(null), { once: true })),
    ]);
    if (expired(signal)) { cancel(); return null; }
    if (!object || !Number.isSafeInteger(object.size) || object.size < 1 || object.size > ZONE_TEST_IO_LIMITS.bytes) return null;
    reader = object.body.getReader();
    signal.addEventListener('abort', cancel, { once: true });
    const bytes = new Uint8Array(object.size);
    let offset = 0;
    let chunks = 0;
    for (;;) {
      if (expired(signal)) return null;
      const next = await reader.read();
      if (expired(signal)) return null;
      if (next.done) break;
      if (!(next.value instanceof Uint8Array) || next.value.byteLength === 0
        || ++chunks > ZONE_TEST_IO_LIMITS.chunks || next.value.byteLength > bytes.byteLength - offset) return null;
      bytes.set(next.value, offset);
      offset += next.value.byteLength;
    }
    return offset === bytes.byteLength ? decoder.decode(bytes) : null;
  } catch {
    return null;
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    await cancellation;
    reader?.releaseLock();
  }
}

/** A caller keeps its admission until settle() completes after the timeout. */
export function zoneTestDeadline(timeoutMs = ZONE_TEST_IO_LIMITS.timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    async settle() { clearTimeout(timer); },
  };
}
