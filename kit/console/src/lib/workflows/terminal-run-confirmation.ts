import type { StoreContext } from '$lib/server/store-context';
import { acceptedControlResult, protectedContext } from '$lib/stores/control-state';

export type TerminalKind = 'end' | 'close';

export type ZoneTestRow = { runId: string; testId: string; definitionHash: string };

export type TerminalBinding = {
	storeName: string;
	runId: string;
	snapshotId: string;
	zoneTests: ZoneTestRow[];
};

/** Facts from one protected pointer read. They do not establish a terminal outcome. */
export type TerminalRecoveryObservation = {
	program: 'on' | 'off';
	activeRunId: string | null;
	zoneTests: Pick<ZoneTestRow, 'runId' | 'testId'>[];
};

/** A saved End/Close retry record is scoped to the same actor, store and controls endpoint. */
export function hasUnresolvedTerminalRecovery(actor: string | null, clientId: string): boolean {
	if (!actor || typeof sessionStorage === 'undefined') return false;
	try {
		for (let index = 0; index < sessionStorage.length; index++) {
			try {
			const key = sessionStorage.key(index);
			if (!key?.startsWith('aisles-action-v1:')) continue;
			const identity: unknown = JSON.parse(key.slice('aisles-action-v1:'.length));
			if (!Array.isArray(identity) || identity.length !== 4 || identity[0] !== actor || identity[1] !== clientId || identity[2] !== `/stores/${clientId}/controls` || typeof identity[3] !== 'string' || (identity[3] !== 'end' && !identity[3].startsWith('close:'))) continue;
			const raw = sessionStorage.getItem(key);
			if (!raw || raw.length > 64000) continue;
			const value: unknown = JSON.parse(raw);
			if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
			const saved = value as { version?: unknown; actor?: unknown; clientId?: unknown; endpoint?: unknown; body?: unknown };
			if (saved.version !== 1 || saved.actor !== actor || saved.clientId !== clientId || saved.endpoint !== `/stores/${clientId}/controls` || !saved.body || typeof saved.body !== 'object' || Array.isArray(saved.body)) continue;
			const action = (saved.body as { action?: unknown; requestId?: unknown }).action;
			if ((action === 'endRun' || action === 'finalClose') && typeof (saved.body as { requestId?: unknown }).requestId === 'string') return true;
			} catch { /* An unrelated malformed entry cannot hide a valid saved request. */ }
		}
	} catch { /* Storage is unavailable or contains no usable saved terminal request. */ }
	return false;
}

/** A partial cleanup receipt must remain unknown instead of claiming success. */
export function acceptedTerminalResult(value: unknown, clientId: string): boolean {
	if (!acceptedControlResult(value, clientId)) return false;
	const pointer = (value as {state: {pointer: {programRun: unknown; zoneTests: unknown[]} | null}}).state.pointer;
	return pointer !== null && pointer.programRun === null && pointer.zoneTests.length === 0;
}

export function terminalRequestId(kind: TerminalKind) {
	return `${kind === 'end' ? 'end-run' : 'close-run'}-${crypto.randomUUID()}`;
}

/** Fresh protected context must match the intended run before binding a terminal command. */
export function bindTerminalContext(body: unknown, clientId: string, runId: string, role: StoreContext['store']['role']): TerminalBinding | null {
	const result = protectedContext(body, clientId);
	if (!result || result.context.store.role !== role || role !== 'principal') return null;
	if (result.context.controls.status !== 'available') return null;
	const pointer = result.context.controls.pointer;
	if (pointer.programRun?.runId !== runId) return null;
	return {
		storeName: result.context.store.name,
		runId,
		snapshotId: pointer.snapshotId,
		zoneTests: pointer.zoneTests.map((test) => ({ runId: test.runId, testId: test.testId, definitionHash: test.definitionHash }))
	};
}

/** A recovery retry needs a fresh, role-matched pointer with every displayable fact. */
export function terminalRecoveryObservation(context: StoreContext, clientId: string, role: StoreContext['store']['role']): TerminalRecoveryObservation | null {
	if (role !== 'principal' || context.store.clientId !== clientId || context.store.role !== role || context.controls.status !== 'available') return null;
	const pointer = context.controls.pointer;
	return {
		program: pointer.program,
		activeRunId: pointer.programRun?.runId ?? null,
		zoneTests: pointer.zoneTests.map(({ runId, testId }) => ({ runId, testId }))
	};
}

export function terminalDifference(kind: TerminalKind): string {
	if (kind === 'end') {
		return 'End aborts the measured run. Close is a separate action that finishes the run after final report review. A final report can already be reviewed when you choose End.';
	}
	return 'Close finishes the run after final report review. End is separate: it aborts measurement without that reviewed close.';
}

export function terminalOutcome(kind: TerminalKind): string {
	return kind === 'end'
		? 'The saved run becomes aborted. This is permanent and cannot be resumed.'
		: 'The run is marked closed after review (saved status: read). This is permanent and cannot be resumed.';
}
