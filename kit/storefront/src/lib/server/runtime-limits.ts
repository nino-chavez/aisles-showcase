// No imports: the release-suite runner reads these under Node's type stripping, which cannot load aisles-core's
// TypeScript from node_modules.
// The owner's kill-switch target is 60 seconds (build plan O6, 2026-09-27). 03 requires
// T_ptr + T_refresh to fit inside it: re-read the pointer every 55 s, with a 5 s deadline.
export const AISLES_RUNTIME_LIMITS = {
	pointerTtlMs: 55_000,
	pointerRefreshTimeoutMs: 5_000,
	// A new or idle Worker isolate has no fresh pointer. The request waits this long for the refresh and the table
	// before defaulting (aisles-core 5b9997b); the refresh keeps its own 5 s deadline in the background.
	pointerWaitMs: 250,
	// One table read may take this long before it counts as failed and waits out the pointer TTL.
	tableLoadTimeoutMs: 5_000,
	classifyTimeoutMs: 250,
	breaker: { failures: 3, windowMs: 60_000, cooldownMs: 60_000 }
} as const;
