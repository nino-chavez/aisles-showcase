import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import SectionsPage from '../../routes/stores/[clientId]/sections/+page.svelte';
import type { StoreContext } from '$lib/server/store-context';
import type { ControlHold } from 'aisles-core';

const at = '2026-10-06T16:00:00.000Z';
function context(role: StoreContext['store']['role'], hold: ControlHold): StoreContext {
	return { store: { clientId: 'store', name: 'Synthetic store', role },
		storeRead: { source: 'synthetic test', retrievedAt: at }, storefrontObservation: { status: 'not_observed' },
		controls: { status: 'available', source: { source: 'synthetic test', retrievedAt: at },
			pointer: { clientId: 'store', tableVersion: 'v1', generation: 1, program: 'off', programRun: null, zones: { hero: 'off' }, zoneTests: [], updatedAt: at, updatedBy: 'actor', snapshotId: 'snapshot' },
			program: { state: 'clear' }, zones: { hero: hold },
			sectionInventory: { status: 'available', zones: { hero: hold } } } };
}
afterEach(() => { cleanup(); sessionStorage.clear(); vi.restoreAllMocks(); });

it('shows a saved section approval without offering the merchant a duplicate approval action', async () => {
	render(SectionsPage, { props: { data: { context: context('merchant', { state: 'held', offActionId: 'current-off', approval: { approvalId: 'saved-approval', userId: 'merchant' } }) } as never } });
	await expect.element(page.getByText('Merchant approval saved', { exact: true })).toBeVisible();
	await expect.element(page.getByText('Merchant approval is saved for this section hold. Restoring the section is a separate action by an authorized operator, merchant, or principal.', { exact: true })).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Approve section resumption', exact: true })).not.toBeInTheDocument();
});
it('offers section approval for a newer unapproved hold and keeps principals out of merchant approval', async () => {
	render(SectionsPage, { props: { data: { context: context('merchant', { state: 'held', offActionId: 'newer-off', approval: null }) } as never } });
	await expect.element(page.getByText('Approval required', { exact: true })).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Approve section resumption', exact: true })).toBeVisible();
	cleanup();
	render(SectionsPage, { props: { data: { context: context('principal', { state: 'held', offActionId: 'current-off', approval: { approvalId: 'saved-approval', userId: 'merchant' } }) } as never } });
	await expect.element(page.getByText('Merchant approval saved', { exact: true })).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Approve section resumption', exact: true })).not.toBeInTheDocument();
});
it('keeps clear and unknown section holds distinct', async () => {
	render(SectionsPage, { props: { data: { context: context('merchant', { state: 'clear' }) } as never } });
	await expect.element(page.getByText('No merchant hold', { exact: true })).toBeVisible();
	cleanup();
	render(SectionsPage, { props: { data: { context: context('merchant', { state: 'unknown' }) } as never } });
	await expect.element(page.getByText('Unavailable', { exact: true })).toBeVisible();
});

it('separates a restored section setting from its retained approval', async () => {
 const store = context('merchant', { state: 'held', offActionId: 'current-off', approval: { approvalId: 'saved-approval', userId: 'merchant' } });
 if (store.controls.status !== 'available') throw new Error('expected controls');
 store.controls.pointer.zones.hero = 'current';
 render(SectionsPage, { props: { data: { context: store } as never } });
 await expect.element(page.getByText('Merchant approval is saved for this section hold. The section is set to use the current table.', { exact: true })).toBeVisible();
 await expect.element(page.getByText(/Restoring the section is a separate action/)).not.toBeInTheDocument();
});
