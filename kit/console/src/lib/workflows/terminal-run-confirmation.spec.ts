import { describe, expect, it, vi } from 'vitest';
import { bindTerminalContext, hasUnresolvedTerminalRecovery, terminalRecoveryObservation } from './terminal-run-confirmation';

const at = '2026-10-06T16:00:00.000Z';

it('does not let a corrupt unrelated record hide this actor’s saved terminal request', () => {
 const actor = 'principal-a';
 const key = 'aisles-action-v1:' + JSON.stringify([actor, 'store', '/stores/store/controls', 'close:report:review']);
 const entries = new Map([
  ['aisles-action-v1:invalid-json', '{'],
  [key, JSON.stringify({version: 1, actor, clientId: 'store', endpoint: '/stores/store/controls', body: {action: 'finalClose', requestId: 'saved-close', runId: 'run-a', expectedSnapshotId: 'snapshot-a'}})]
 ]);
 vi.stubGlobal('sessionStorage', {length: entries.size, key: (index: number) => [...entries.keys()][index] ?? null, getItem: (name: string) => entries.get(name) ?? null});
 try {
  expect(hasUnresolvedTerminalRecovery(actor, 'store')).toBe(true);
  expect(hasUnresolvedTerminalRecovery('principal-b', 'store')).toBe(false);
  expect(hasUnresolvedTerminalRecovery(actor, 'another-store')).toBe(false);
 } finally { vi.unstubAllGlobals(); }
});
const body = {
	store: { clientId: 'store', name: 'Kibble & Co.', role: 'principal' as const },
	storeRead: { source: 'test', retrievedAt: at },
	storefrontObservation: { status: 'not_observed' as const },
	controls: {
		status: 'available' as const,
		source: { source: 'test', retrievedAt: at },
		pointer: {
			clientId: 'store',
			tableVersion: 'synthetic-v2',
			generation: 1,
			program: 'on' as const,
			programRun: { runId: 'run-a', holdoutShare: 0.2 },
			zones: {},
			zoneTests: [{ runId: 'section-1', testId: 'hero-test', definitionHash: 'a'.repeat(64) }],
			updatedAt: at,
			updatedBy: 'actor',
			snapshotId: 'snapshot-a'
		},
		program: { state: 'clear' as const },
		zones: {}
	}
};

describe('bindTerminalContext', () => {
	it('binds a fresh principal pointer for the intended run', () => {
		expect(bindTerminalContext(body, 'store', 'run-a', 'principal')).toEqual({
			storeName: 'Kibble & Co.',
			runId: 'run-a',
			snapshotId: 'snapshot-a',
			zoneTests: [{ runId: 'section-1', testId: 'hero-test', definitionHash: 'a'.repeat(64) }]
		});
	});

	it('refuses foreign, mismatched or unreadable context', () => {
		expect(bindTerminalContext(body, 'other-store', 'run-a', 'principal')).toBeNull();
		expect(bindTerminalContext(body, 'store', 'run-b', 'principal')).toBeNull();
		expect(bindTerminalContext(body, 'store', 'run-a', 'operator')).toBeNull();
		expect(bindTerminalContext({ ...body, controls: { ...body.controls, status: 'unavailable' } }, 'store', 'run-a', 'principal')).toBeNull();
	});
});

describe('terminalRecoveryObservation', () => {
	it('keeps only current pointer facts after a protected reread', () => {
		expect(terminalRecoveryObservation({
			...body,
			controls: {
				...body.controls,
				pointer: { ...body.controls.pointer, program: 'off', programRun: null }
			}
		}, 'store', 'principal')).toEqual({
			program: 'off',
			activeRunId: null,
			zoneTests: [{ runId: 'section-1', testId: 'hero-test' }]
		});
	});

	it('refuses empty, unavailable, foreign, and changed-role rereads', () => {
		expect(terminalRecoveryObservation({ ...body, controls: { status: 'empty', source: body.controls.source } }, 'store', 'principal')).toBeNull();
		expect(terminalRecoveryObservation({ ...body, controls: { status: 'unavailable', source: body.controls.source } }, 'store', 'principal')).toBeNull();
		expect(terminalRecoveryObservation({ ...body, store: { ...body.store, clientId: 'other-store' } }, 'store', 'principal')).toBeNull();
		expect(terminalRecoveryObservation({ ...body, store: { ...body.store, role: 'operator' } }, 'store', 'principal')).toBeNull();
	});
});
