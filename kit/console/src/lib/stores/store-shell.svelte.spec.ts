import { commands, page, userEvent } from 'vitest/browser';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render } from 'vitest-browser-svelte';
import { tick } from 'svelte';
import StoreHomeFixture from './StoreHomeFixture.svelte';
import type { StoreContext } from '$lib/server/store-context';

const navigation = vi.hoisted(() => ({ callbacks: [] as Array<() => void>, invalidate: vi.fn(async () => {}) }));
vi.mock('$app/navigation', () => ({ beforeNavigate: (cb: () => void) => navigation.callbacks.push(cb), invalidateAll: navigation.invalidate }));
vi.mock('$app/state', () => ({ page: { url: new URL('https://console.test/stores/synthetic-store') } }));
declare module 'vitest/internal/browser' { interface BrowserCommands { captureConsoleScreen(name: string): Promise<void>; } }
const at = '2026-10-06T16:00:00.000Z';
function context(id = 'synthetic-store', role: 'operator' | 'merchant' = 'operator'): StoreContext {
	return { store: { clientId: id, name: id === 'synthetic-store' ? 'Kibble & Co.' : 'Second synthetic store', role },
		storeRead: { source: 'synthetic test', retrievedAt: at },
		controls: { status: 'available', source: { source: 'synthetic test', retrievedAt: at },
			pointer: { clientId: id, tableVersion: 'synthetic-v2', generation: 1, program: 'on', programRun: null, zones: {}, zoneTests: [], updatedAt: at, updatedBy: 'synthetic actor', snapshotId: 'synthetic-snapshot' },
			program: { state: 'clear' }, zones: {} }, storefrontObservation: { status: 'not_observed' } };
}
function state(ctx: StoreContext, program: 'on' | 'off' = 'off') {
	if (ctx.controls.status !== 'available') throw new Error('fixture needs available controls');
	return { pointer: { ...ctx.controls.pointer, program }, program: ctx.controls.program, zones: ctx.controls.zones };
}
function readback(ctx: StoreContext, program: 'on' | 'off' = 'off') {
	return { ...ctx, controls: { ...ctx.controls, ...state(ctx, program) } };
}
function mount(ctx = context()) { return render(StoreHomeFixture, { props: { context: ctx } }); }
async function submit() { await page.getByRole('button', { name: /^(Turn program off|Keep program off|Hold program off|New program hold)$/ }).click(); await page.getByRole('dialog').getByRole('button', { name: /^(Turn program off|Keep program off|Hold program off|New program hold)$/ }).click(); }
async function capture(name: string) { await document.fonts.load('700 32px "Barlow Condensed"'); await document.fonts.load('400 16px Barlow'); await commands.captureConsoleScreen(name); }
afterEach(() => { cleanup(); vi.restoreAllMocks(); navigation.callbacks.length = 0; document.documentElement.style.fontSize = ''; });

it('renders the whole home, selected desktop rail and phone menu at normal and 200% text', async () => {
	await page.viewport(1440, 1000); mount();
	await expect.element(page.getByRole('heading', { name: 'Kibble & Co.' })).toBeVisible();
	await expect.element(page.getByRole('link', { name: 'Store home', exact: true })).toHaveAttribute('aria-current', 'page');
	await capture('home-desktop');
	await page.viewport(390, 844); await capture('home-phone');
	window.scrollTo(0, document.documentElement.scrollHeight); await capture('home-phone-bottom'); window.scrollTo(0, 0);
	await page.getByRole('button', { name: 'Menu' }).click();
	await expect.element(page.getByRole('link', { name: 'Switch store' })).toBeVisible(); await capture('menu-phone');
	await page.getByRole('button', { name: 'Menu' }).click();
	document.documentElement.style.fontSize = '200%';
	await expect.poll(() => document.documentElement.scrollWidth - document.documentElement.clientWidth).toBe(0);
	await capture('home-phone-text200');
	window.scrollTo(0, document.documentElement.scrollHeight); await capture('home-phone-text200-bottom'); window.scrollTo(0, 0);
});

it('traps focus, closes with Escape and preserves an unknown request when closing pending confirmation', async () => {
	await page.viewport(390, 844); mount();
	vi.spyOn(window, 'fetch').mockImplementation(() => new Promise(() => {}));
	const off = page.getByRole('button', { name: /^(Turn program off|Keep program off|Hold program off|New program hold)$/ });
	await off.click(); await userEvent.keyboard('[Tab]'); await expect.element(page.getByRole('button', { name: 'Cancel', exact: true })).toHaveFocus();
	await userEvent.keyboard('{Shift>}{Tab}{/Shift}'); await expect.element(page.getByRole('dialog').getByRole('button', { name: /^(Turn program off|Keep program off|Hold program off|New program hold)$/ })).toHaveFocus();
	await userEvent.keyboard('[Escape]'); await expect.element(off).toHaveFocus();
	await submit(); await capture('pending-phone');
	await page.getByRole('button', { name: 'Dismiss' }).click();
	await expect.element(page.getByText(/request may already have applied/)).toBeVisible();
	await expect.element(off).toBeDisabled();
});

it('reconciles before retry, freezes the entire original command after snapshot refresh, and verifies a separate read', async () => {
	await page.viewport(1440, 1000); const ctx = context(), mounted = mount(ctx); const bodies: unknown[] = [];
	vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
		if (String(input).includes('/context')) return Response.json(readback(ctx));
		bodies.push(JSON.parse(String(init?.body))); if (bodies.length === 1) throw new Error('lost reply');
		return Response.json({ ok: true, state: state(ctx) });
	});
	await submit(); await expect.element(page.getByText(/outcome is unknown/)).toBeVisible();
	await expect.element(page.getByRole('button', { name: /^(Turn program off|Keep program off|Hold program off|New program hold)$/ })).toBeDisabled();
	await expect.element(page.getByRole('button', { name: 'Retry exact saved request' })).not.toBeInTheDocument(); await capture('unknown-desktop');
	const refreshed = context(); if (refreshed.controls.status === 'available') refreshed.controls.pointer.snapshotId = 'new-snapshot';
	await mounted.rerender({ context: refreshed });
	await page.getByRole('button', { name: 'Check current state' }).click(); await page.getByRole('button', { name: 'Retry exact saved request' }).click();
	await expect.element(page.getByText(/separate read confirms/)).toBeVisible(); await expect.element(page.getByText('off', { exact: true })).toBeVisible(); expect(bodies).toHaveLength(2); expect(bodies[1]).toEqual(bodies[0]);
	await expect.element(page.getByRole('dialog')).not.toBeInTheDocument(); await capture('result-desktop');
});

it('updates store and role and suppresses an old response without aborting a newer request', async () => {
	await page.viewport(1440, 1000); const a = context(), b = context('store-b', 'merchant'), mounted = mount(a);
	let resolveA!: (r: Response) => void, resolveB!: (r: Response) => void; let bSignal: AbortSignal | undefined;
	vi.spyOn(window, 'fetch').mockImplementation((input, init) => {
		if (String(input).includes('/context')) return Promise.resolve(Response.json(readback(b)));
		if (String(input).includes('/synthetic-store/')) return new Promise(resolve => { resolveA = resolve; });
		bSignal = init?.signal as AbortSignal; return new Promise(resolve => { resolveB = resolve; });
	});
	await submit(); await mounted.rerender({ context: b });
	await expect.element(page.getByRole('heading', { name: 'Second synthetic store' })).toBeVisible();
	await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
	await expect.element(page.getByRole('link', { name: 'Sessions & trace' })).not.toBeInTheDocument();
	await submit(); resolveA(Response.json({ ok: true, state: state(a) })); await tick();
	expect(bSignal?.aborted).toBe(false);
	resolveB(Response.json({ ok: true, state: state(b) }));
	await expect.element(page.getByText(/separate read confirms/)).toBeVisible();
});

it.each(['navigation', 'role'])('clears pending intent on %s and ignores late results', async change => {
	await page.viewport(1440, 1000); const ctx = context(), mounted = mount(ctx); let resolve!: (r: Response) => void;
	vi.spyOn(window, 'fetch').mockImplementation(() => new Promise(r => { resolve = r; })); await submit();
	if (change === 'navigation') navigation.callbacks.forEach(cb => cb()); else await mounted.rerender({ context: context('synthetic-store', 'merchant') });
	await tick(); resolve(Response.json({ ok: true, state: state(ctx) })); await tick();
	await expect.element(page.getByRole('dialog')).not.toBeInTheDocument(); await expect.element(page.getByRole('status')).not.toBeInTheDocument();
});

it.each([401, 403])('clears protected content after access response %i', async code => {
	await page.viewport(1440, 1000); mount(); vi.spyOn(window, 'fetch').mockResolvedValue(Response.json({ ok: false }, { status: code }));
	await submit(); await expect.element(page.getByRole('heading', { name: 'Store access needs to be checked.' })).toBeVisible();
	await expect.element(page.getByText('Kibble & Co.', { exact: true })).not.toBeInTheDocument(); await capture(`access-${code}-desktop`);
});

it('treats malformed success as unknown and refuses retry after unavailable readback', async () => {
	await page.viewport(1440, 1000); mount();
	vi.spyOn(window, 'fetch').mockImplementation(async input => String(input).includes('/context') ? Response.json({ ...context(), controls: { status: 'unavailable' } }) : Response.json({ ok: true, state: {} }));
	await submit(); await expect.element(page.getByText(/outcome is unknown/)).toBeVisible();
	await page.getByRole('button', { name: 'Check current state' }).click();
	await expect.element(page.getByText(/Retry is unavailable/)).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Retry exact saved request' })).not.toBeInTheDocument();
});

it('distinguishes an accepted write from failed readback and renders actual refusal separately', async () => {
	await page.viewport(1440, 1000); const ctx = context(); mount(ctx);
	const fetch = vi.spyOn(window, 'fetch').mockImplementation(async input => String(input).includes('/context') ? Response.json({}, { status: 503 }) : Response.json({ ok: true, state: state(ctx) }));
	await submit(); await expect.element(page.getByText(/accepted, but a separate read did not confirm/)).toBeVisible();
	fetch.mockResolvedValue(Response.json({ ok: false, reason: 'conflict', state: state(ctx) }, { status: 409 }));
	await submit(); await expect.element(page.getByText(/was refused \(conflict\)/)).toBeVisible(); await capture('refused-desktop');
});

it('keeps known empty reads distinct from unavailable and keeps emergency off accessible', async () => {
	await page.viewport(390, 844); const ctx = context(); ctx.controls = { status: 'empty', source: { source: 'synthetic test', retrievedAt: at } }; const mounted = mount(ctx);
	await expect.element(page.getByText('No live version', { exact: true })).toBeVisible(); await expect.element(page.getByText(/10\/6\/2026.*UTC/)).toBeVisible();
	ctx.controls = { status: 'unavailable', source: { source: 'synthetic test', retrievedAt: null, attemptedAt: at } }; await mounted.rerender({ context: structuredClone(ctx) });
	await expect.element(page.getByRole('button', { name: /^(Turn program off|Keep program off|Hold program off|New program hold)$/ })).toBeEnabled(); await capture('unavailable-phone');
});

it('sends emergency off from unavailable business state with a null snapshot', async () => {
	await page.viewport(1440, 1000); const ctx = context(), missing = context(); missing.controls = { status: 'unavailable', source: { source: 'synthetic test', retrievedAt: null, attemptedAt: at } }; mount(missing);
	const fetch = vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
		if (String(input).includes('/context')) return Response.json(readback(ctx));
		expect(JSON.parse(String(init?.body))).toMatchObject({ action: 'programOff', expectedSnapshotId: null });
		return Response.json({ ok: true, state: state(ctx) });
	});
	await submit(); await expect.element(page.getByText(/separate read confirms/)).toBeVisible(); expect(fetch).toHaveBeenCalledTimes(2);
});

it('rejects a success envelope for the wrong store', async () => {
	await page.viewport(1440, 1000); mount(); vi.spyOn(window, 'fetch').mockResolvedValue(Response.json({ ok: true, state: state(context('wrong-store')) }));
	await submit(); await expect.element(page.getByText(/outcome is unknown/)).toBeVisible();
	await expect.element(page.getByRole('button', { name: /^(Turn program off|Keep program off|Hold program off|New program hold)$/ })).toBeDisabled();
});

it('clears protected details immediately when sign-out begins and ignores the late result', async () => {
	await page.viewport(1440, 1000); const ctx = context(); mount(); let resolve!: (r: Response) => void;
	vi.spyOn(window, 'fetch').mockImplementation(() => new Promise(r => { resolve = r; })); await submit();
	await page.getByRole('button', { name: 'Dismiss' }).click();
	const form = document.querySelector<HTMLFormElement>('form[action="/logout"]')!;
	form.addEventListener('submit', event => event.preventDefault()); form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
	await tick(); resolve(Response.json({ ok: true, state: state(ctx) })); await tick();
	await expect.element(page.getByRole('heading', { name: 'Store access needs to be checked.' })).toBeVisible();
	await expect.element(page.getByRole('status')).not.toBeInTheDocument();
});

it('turns an unanswered request into an unknown outcome at the transport deadline', async () => {
	await page.viewport(1440, 1000); mount();
	vi.spyOn(window, 'fetch').mockImplementation((_input, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))));
	await submit(); await expect.element(page.getByText(/outcome is unknown/), { timeout: 7000 }).toBeVisible();
	await expect.element(page.getByRole('button', { name: /^(Turn program off|Keep program off|Hold program off|New program hold)$/ })).toBeDisabled();
}, 10000);


it('renders Stores with explicit roles and a separate empty-access recovery', async () => {
	await page.viewport(1440, 1000);
	const mounted = render(StoreHomeFixture, { props: { context: context(), entry: true, stores: [context().store, context('store-b', 'merchant').store] } });
	await expect.element(page.getByRole('link', { name: 'Kibble & Co. Operator' })).toHaveAttribute('href', '/stores/synthetic-store');
	await capture('stores-desktop');
	await page.viewport(390, 844); await mounted.rerender({ stores: [] });
	await expect.element(page.getByText('You do not have access to a store yet.')).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Sign out' })).toBeVisible(); await capture('stores-empty-phone');
});


it('clears the entire store when a program action loses authority', async () => {
 await page.viewport(1440, 1000);
 const ctx = {...context(), store: {...context().store, role: 'principal' as const}};
 if (ctx.controls.status === 'available') ctx.controls.pointer.program = 'off';
 vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
  if (init?.method === 'POST') return Response.json({ok: false, reason: 'forbidden'}, {status: 403});
  if (String(input).includes('/context')) return Response.json(ctx);
  return Response.json({ok: false}, {status: 503});
 });
 render(StoreHomeFixture, {props: {context: ctx, program: true}});
 await page.getByRole('button', {name: 'Turn program on', exact: true}).click();
 await expect.element(page.getByRole('heading', {name: 'Store access needs to be checked.'})).toBeVisible();
 await expect.element(page.getByText('Kibble & Co.', {exact: true})).not.toBeInTheDocument();
});


it('shows the terminal consequence inside the complete principal page on desktop and phone', async () => {
 const ctx = {...context(), store: {...context().store, role: 'principal' as const}};
 if (ctx.controls.status !== 'available') throw new Error('fixture requires available pointer');
 ctx.controls.pointer.programRun = {runId: 'synthetic-measured-run', holdoutShare: 0.1};
 ctx.controls.pointer.zoneTests = [{runId: 'synthetic-section-run', testId: 'product-hero', definitionHash: 'c'.repeat(64)}];
 vi.spyOn(window, 'fetch').mockImplementation(async input => String(input).includes('/context') ? Response.json(ctx) : Response.json({ok: false}, {status: 503}));
 await page.viewport(1440, 1000);
 render(StoreHomeFixture, {props: {context: ctx, program: true}});
 await page.getByRole('button', {name: 'End measured run', exact: true}).click();
 const modal = page.getByRole('dialog');
 const cancel = modal.getByRole('button', {name: 'Cancel', exact: true});
 const end = modal.getByRole('button', {name: 'End measured run', exact: true});
 const exactIds = page.getByText('Show exact test and run IDs', {exact: true});
 const summary = document.querySelector<HTMLElement>('dialog summary')!;
 const cancelNode = document.querySelector<HTMLButtonElement>('dialog .actions > button')!;
 expect(summary.compareDocumentPosition(cancelNode) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 expect(summary.tabIndex).toBe(0);
 await expect.element(page.getByText('product-hero · synthetic-section-run')).not.toBeVisible();
 await expect.element(cancel).toHaveFocus();
 await userEvent.keyboard('{Shift>}{Tab}{/Shift}'); await expect.element(exactIds).toHaveFocus();
 await userEvent.keyboard('[Enter]'); await expect.element(page.getByText('product-hero · synthetic-section-run')).toBeVisible();
 await userEvent.keyboard('[Enter]'); await expect.element(page.getByText('product-hero · synthetic-section-run')).not.toBeVisible();
 await userEvent.keyboard('{Shift>}{Tab}{/Shift}'); await expect.element(end).toHaveFocus();
 await userEvent.keyboard('[Tab]'); await expect.element(exactIds).toHaveFocus();
 await userEvent.keyboard('[Tab]'); await expect.element(cancel).toHaveFocus();
 await capture('terminal-confirmation-desktop');
 await page.viewport(390, 844); await capture('terminal-confirmation-phone');
 document.documentElement.style.fontSize = '200%';
 await expect.poll(() => document.documentElement.scrollWidth - document.documentElement.clientWidth).toBe(0);
 await capture('terminal-confirmation-phone-text200-top');
 const dialog = document.querySelector('dialog')!; dialog.scrollTop = dialog.scrollHeight;
 await capture('terminal-confirmation-phone-text200-bottom');
 await userEvent.keyboard('[Escape]');
 await expect.element(page.getByRole('button', {name: 'End measured run', exact: true})).toHaveFocus();
});

it('refreshes the protected header after a child write without replacing the page',async()=>{
 navigation.invalidate.mockClear();const ctx=context();
 vi.spyOn(window,'fetch').mockResolvedValue(Response.json(readback(ctx)));
 mount(ctx);
 window.dispatchEvent(new CustomEvent('aisles-records-changed',{detail:{clientId:'synthetic-store'}}));
 await expect.element(page.getByText('operator · Program off',{exact:true})).toBeVisible();
 await expect.element(page.getByRole('heading',{name:'Kibble & Co.'})).toBeVisible();
 expect(navigation.invalidate).not.toHaveBeenCalled();
});

it('labels a pending child-write refresh instead of presenting the old program state as current',async()=>{
 const ctx=context();let finish!:(value:Response)=>void;
 vi.spyOn(window,'fetch').mockImplementation(()=>new Promise(resolve=>finish=resolve));
 mount(ctx);
 window.dispatchEvent(new CustomEvent('aisles-records-changed',{detail:{clientId:'synthetic-store'}}));
 await expect.element(page.getByText('operator · Checking program state',{exact:true})).toBeVisible();
 finish(Response.json(readback(ctx)));
 await expect.element(page.getByText('operator · Program off',{exact:true})).toBeVisible();
});

it('labels the header unavailable when a child-write refresh fails',async()=>{
 vi.spyOn(window,'fetch').mockResolvedValue(Response.json({ok:false},{status:503}));
 mount(context());
 window.dispatchEvent(new CustomEvent('aisles-records-changed',{detail:{clientId:'synthetic-store'}}));
 await expect.element(page.getByText('operator · Program state unavailable',{exact:true})).toBeVisible();
});

it('does not restore protected content from a delayed refresh after access was revoked',async()=>{
 const ctx=context();let finish!:(value:Response)=>void;let requests=0;
 vi.spyOn(window,'fetch').mockImplementation(()=>++requests===1?new Promise(resolve=>finish=resolve):Promise.resolve(Response.json({ok:false},{status:403})));
 mount(ctx);
 window.dispatchEvent(new CustomEvent('aisles-records-changed',{detail:{clientId:'synthetic-store'}}));
 window.dispatchEvent(new CustomEvent('aisles-records-changed',{detail:{clientId:'synthetic-store'}}));
 await expect.element(page.getByRole('heading',{name:'Store access needs to be checked.'})).toBeVisible();
 finish(Response.json(readback(ctx)));await tick();
 await expect.element(page.getByRole('heading',{name:'Kibble & Co.'})).not.toBeInTheDocument();
});
