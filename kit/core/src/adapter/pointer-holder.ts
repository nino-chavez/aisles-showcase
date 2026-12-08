import type { Pointer } from '../contracts/layout-table-and-pointer.js';

// Older edge pointers omit programRun while a rollout is in progress.
export type AdapterPointer = Omit<Pick<Pointer, 'clientId' | 'tableVersion' | 'generation' | 'program' | 'programRun' | 'publication' | 'zones' | 'zoneTests' | 'snapshotId'>, 'programRun'>
  & { programRun?: Pointer['programRun'] };

export type PointerRefreshFailure = 'refresh_failed' | 'refresh_timeout';
export type PointerDefaultReason = 'cold_start' | 'no_table' | 'program_off' | PointerRefreshFailure | 'stale_pointer';

export type PointerRead =
  | { ready: true; pointer: AdapterPointer }
  /** `lastFailure` is set while the most recent refresh failed, so a caller can skip waiting on the next one. */
  | { ready: false; reason: PointerDefaultReason; pointer?: AdapterPointer; lastFailure?: PointerRefreshFailure };

export interface AdapterClock {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface PointerHolderOptions {
  clock: AdapterClock;
  pointerTtlMs: number;
  pointerRefreshTimeoutMs: number;
  fetchPointer(signal: AbortSignal): Promise<AdapterPointer>;
}

export interface PointerHolder {
  current(): PointerRead;
  refreshIfDue(): Promise<void> | null;
}

type RefreshResult =
  | { ok: true; pointer: AdapterPointer }
  | { ok: false; reason: PointerRefreshFailure; cause?: string };

/** One line for a log record: the error's message, bounded, never its stack. */
export function describeFailure(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

function copyPointer(pointer: AdapterPointer): AdapterPointer {
  return {
    clientId: pointer.clientId,
    tableVersion: pointer.tableVersion,
    generation: pointer.generation,
    program: pointer.program,
    programRun: pointer.programRun === undefined || pointer.programRun === null ? null : { ...pointer.programRun },
    ...(pointer.publication === undefined ? {} : { publication: pointer.publication === null ? null : { ...pointer.publication } }),
    zones: { ...pointer.zones },
    zoneTests: pointer.zoneTests.map(({ runId, testId, definitionHash }) => ({ runId, testId, definitionHash })),
    snapshotId: pointer.snapshotId,
  };
}

function usable(pointer: AdapterPointer | null, fallback: PointerDefaultReason): PointerRead {
  if (pointer === null) return { ready: false, reason: fallback };
  if (pointer.tableVersion === null) return { ready: false, reason: 'no_table', pointer: copyPointer(pointer) };
  if (pointer.program === 'off') return { ready: false, reason: 'program_off', pointer: copyPointer(pointer) };
  return { ready: true, pointer: copyPointer(pointer) };
}

async function boundedRefresh(options: PointerHolderOptions): Promise<RefreshResult> {
  const controller = new AbortController();

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: RefreshResult): void => {
      if (settled) return;
      settled = true;
      options.clock.clearTimeout(timeout);
      resolve(result);
    };
    const timeout = options.clock.setTimeout(() => {
      controller.abort();
      finish({ ok: false, reason: 'refresh_timeout' });
    }, options.pointerRefreshTimeoutMs);

    let fetch: Promise<AdapterPointer>;
    try {
      fetch = options.fetchPointer(controller.signal);
    } catch {
      finish({ ok: false, reason: 'refresh_failed' });
      return;
    }
    fetch.then(
      (pointer) => finish({ ok: true, pointer: copyPointer(pointer) }),
      (error: unknown) => finish({ ok: false, reason: 'refresh_failed', cause: describeFailure(error) }),
    );
  });
}

export function createPointerHolder(options: PointerHolderOptions): PointerHolder {
  let pointer: AdapterPointer | null = null;
  let fetchedAt: number | null = null;
  let lastFailure: PointerDefaultReason = 'cold_start';
  let refreshInFlight: Promise<void> | null = null;

  const current = (): PointerRead => {
    if (fetchedAt === null || options.clock.now() >= fetchedAt + options.pointerTtlMs + options.pointerRefreshTimeoutMs) {
      return {
        ready: false,
        reason: pointer === null ? lastFailure : 'stale_pointer',
        ...(lastFailure === 'refresh_failed' || lastFailure === 'refresh_timeout' ? { lastFailure } : {}),
      };
    }
    return usable(pointer, lastFailure);
  };
  const logFailure = (reasonCode: PointerRefreshFailure, cause?: string): void => {
    console.error(JSON.stringify({ message: 'aisles pointer refresh failed', reasonCode, ...(cause === undefined ? {} : { cause }) }));
  };

  const refreshIfDue = (): Promise<void> | null => {
    const due = fetchedAt === null || options.clock.now() >= fetchedAt + options.pointerTtlMs;
    if (!due) return null;
    if (refreshInFlight !== null) return refreshInFlight;

    // A pointer is dated from when its fetch started: the edge may have read it at any moment after that, so dating
    // it from the reply would let a slow fetch stretch the bound T_ptr + T_refresh by up to T_refresh.
    const startedAt = options.clock.now();
    const refresh = boundedRefresh(options).then((result) => {
      if (result.ok) {
        pointer = result.pointer;
        fetchedAt = startedAt;
        lastFailure = 'cold_start';
      } else {
        lastFailure = result.reason;
        logFailure(result.reason, result.cause);
      }
    }, (error: unknown) => { lastFailure = 'refresh_failed'; logFailure('refresh_failed', describeFailure(error)); });
    const running = refresh.then(() => undefined, () => undefined);
    refreshInFlight = running;
    void running.then(() => {
      if (refreshInFlight === running) refreshInFlight = null;
    });
    return refreshInFlight;
  };

  return { current, refreshIfDue };
}
