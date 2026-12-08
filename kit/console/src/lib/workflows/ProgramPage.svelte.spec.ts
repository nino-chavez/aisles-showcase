import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import ProgramPage from '../../routes/stores/[clientId]/program/+page.svelte';
import type { StoreContext } from '$lib/server/store-context';
import type { ControlHold } from 'aisles-core';

const at = '2026-10-06T16:00:00.000Z';
function context(program: 'on' | 'off', role: StoreContext['store']['role'] = 'principal', hold: ControlHold = { state: 'clear' }): StoreContext {
	return { store: { clientId: 'store', name: 'Synthetic store', role },
		storeRead: { source: 'synthetic test', retrievedAt: at }, storefrontObservation: { status: 'not_observed' },
		controls: { status: 'available', source: { source: 'synthetic test', retrievedAt: at },
			pointer: { clientId: 'store', tableVersion: 'v1', generation: 1, program, programRun: null, zones: {}, zoneTests: [], updatedAt: at, updatedBy: 'actor', snapshotId: 'snapshot' },
			program: hold, zones: {} } };
}
afterEach(() => { cleanup(); sessionStorage.clear(); vi.restoreAllMocks(); });
it('does not offer a fresh Turn program on when it is already on, but keeps unknown request recovery', async () => {
	vi.spyOn(window, 'fetch').mockResolvedValue(Response.json({ ok: false }, { status: 503 }));
	const actor = 'synthetic-session';
	const key = 'aisles-action-v1:' + JSON.stringify([actor, 'store', '/stores/store/controls', 'programOn', null, null, null, null, null, null, null, null]);
	sessionStorage.setItem(key, JSON.stringify({ version: 1, actor, clientId: 'store', endpoint: '/stores/store/controls', body: { action: 'programOn', requestId: 'old-request', expectedSnapshotId: 'before' } }));
	render(ProgramPage, { props: { data: { context: context('on') } as never }, context: new Map([['aisles-actor-key', () => actor]]) });
	await expect.element(page.getByRole('button', { name: 'Turn program on', exact: true })).not.toBeInTheDocument();
	await expect.element(page.getByRole('button', { name: 'Check current state', exact: true })).toBeVisible();
});
it('distinguishes no active run from no history and offers on only while off', async () => {
	vi.spyOn(window, 'fetch').mockResolvedValue(Response.json({ ok: false }, { status: 503 }));
	render(ProgramPage, { props: { data: { context: context('off') } as never } });
	await expect.element(page.getByRole('button', { name: 'Turn program on', exact: true })).toBeVisible();
	await expect.element(page.getByText('No active run', { exact: true })).toBeVisible();
	await expect.element(page.getByText(/for saved run outcomes and reports/)).toBeVisible();
	await expect.element(page.getByText(/before closing the run/)).not.toBeInTheDocument();
});
it('shows a saved program approval without offering the merchant a duplicate approval action', async () => {
	render(ProgramPage, { props: { data: { context: context('off', 'merchant', { state: 'held', offActionId: 'current-off', approval: { approvalId: 'saved-approval', userId: 'merchant' } }) } as never } });
	await expect.element(page.getByText('Merchant approval saved', { exact: true })).toBeVisible();
	await expect.element(page.getByText('Merchant approval is saved for this program hold. An authorized operator, merchant, or principal can turn the program on after the remaining checks.', { exact: true })).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Approve program resumption', exact: true })).not.toBeInTheDocument();
});
it('offers approval again for the current unapproved hold, including one after an earlier approval', async () => {
	render(ProgramPage, { props: { data: { context: context('off', 'merchant', { state: 'held', offActionId: 'newer-off', approval: null }) } as never } });
	await expect.element(page.getByText('Approval required', { exact: true })).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Approve program resumption', exact: true })).toBeVisible();
});
it('keeps clear and unknown program holds distinct', async () => {
	render(ProgramPage, { props: { data: { context: context('off', 'merchant', { state: 'clear' }) } as never } });
	await expect.element(page.getByText('No merchant hold', { exact: true })).toBeVisible();
	cleanup();
	render(ProgramPage, { props: { data: { context: context('off', 'merchant', { state: 'unknown' }) } as never } });
	await expect.element(page.getByText('Unavailable', { exact: true })).toBeVisible();
});

it('shows the current on setting separately from the retained merchant approval', async () => {
 render(ProgramPage, { props: { data: { context: context('on', 'merchant', { state: 'held', offActionId: 'current-off', approval: { approvalId: 'saved-approval', userId: 'merchant' } }) } as never } });
 await expect.element(page.getByText('Merchant approval saved', { exact: true })).toBeVisible();
 await expect.element(page.getByText('Merchant approval is saved for this program hold. The current program setting is on.', { exact: true })).toBeVisible();
 await expect.element(page.getByText(/can turn the program on after/)).not.toBeInTheDocument();
});
