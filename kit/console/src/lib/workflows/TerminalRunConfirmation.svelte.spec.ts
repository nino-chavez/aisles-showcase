import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import TerminalRunConfirmation from './TerminalRunConfirmation.svelte';
import { hasUnresolvedTerminalRecovery } from './terminal-run-confirmation';

const at = '2026-10-06T16:00:00.000Z';

function context(zoneTests: Array<{ runId: string; testId: string; definitionHash: string }> = []) {
	return {
		store: { clientId: 'store', name: 'Kibble & Co.', role: 'principal' },
		storeRead: { source: 'test', retrievedAt: at },
		storefrontObservation: { status: 'not_observed' },
		controls: {
			status: 'available',
			source: { source: 'test', retrievedAt: at },
			pointer: {
				clientId: 'store',
				tableVersion: 'synthetic-v2',
				generation: 1,
				program: 'on',
				programRun: { runId: 'run-a', holdoutShare: 0.2 },
				zones: {},
				zoneTests,
				updatedAt: at,
				updatedBy: 'actor',
				snapshotId: 'snapshot-a'
			},
			program: { state: 'clear' },
			zones: {}
		}
	};
}

function acceptedControl() { const c = context().controls; return {ok: true, state: {...c, pointer: {...c.pointer, program: 'off', programRun: null, zoneTests: []}}}; }

afterEach(() => {
	cleanup();
	sessionStorage.clear();
	vi.restoreAllMocks();
	document.documentElement.style.fontSize = '';
});

for (const kind of ['end', 'close'] as const) {
 for (const reason of ['request_conflict', 'program_run_not_running', 'end_run_coordination_unavailable']) {
  it(`releases a definitive ${kind} refusal but retains uncertain coordination: ${reason}`, async () => {
   const actor = 'principal-terminal-lifecycle';
   const posts: Record<string, unknown>[] = [];
   vi.spyOn(window, 'fetch').mockImplementation(async (_input, init) => {
    if (init?.method !== 'POST') return Response.json(context());
    posts.push(JSON.parse(String(init.body)));
    return Response.json({ ok: false, reason }, { status: 409 });
   });
   const label = kind === 'end' ? 'End measured run' : 'Close program run';
   render(TerminalRunConfirmation, { props: { clientId: 'store', kind, runId: 'run-a', role: 'principal', label, ...(kind === 'close' ? { close: { reportId: 'report-a', reviewId: 'review-a' } } : {}) }, context: new Map([['aisles-actor-key', () => actor]]) });
   await page.getByRole('button', { name: label, exact: true }).click();
   await page.getByRole('dialog').getByRole('button', { name: label, exact: true }).click();
   const uncertain = reason === 'end_run_coordination_unavailable';
   await expect.poll(() => hasUnresolvedTerminalRecovery(actor, 'store'), { timeout: 1000 }).toBe(uncertain);
   const records = Object.keys(sessionStorage).filter(key => key.startsWith('aisles-action-v1:')).map(key => JSON.parse(sessionStorage.getItem(key)!));
   if (uncertain) {
    expect(records).toHaveLength(1);
    expect(records[0].body).toEqual(posts[0]);
    await expect.element(page.getByRole('button', { name: 'Check current state' })).toBeVisible();
   } else {
    expect(records).toHaveLength(0);
    await expect.element(page.getByText(/The service refused this request/)).toBeVisible();
   }
  });
 }
}

it('keeps the accepted End receipt when the refreshed pointer clears its run, then resets for a new run', async () => {
	let current = context();
	vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => init?.method === 'POST'
		? Response.json(acceptedControl()) : Response.json(current));
	const props = { clientId: 'store', kind: 'end' as const, runId: 'run-a' as string | null, role: 'principal' as const, label: 'End measured run' };
	const mounted = render(TerminalRunConfirmation, { props });
	await page.getByRole('button', { name: 'End measured run', exact: true }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'End measured run', exact: true }).click();
	await expect.element(page.getByText(/Request accepted: End measured run/)).toBeVisible();
	await mounted.rerender({ ...props, runId: null });
	await expect.element(page.getByText(/Request accepted: End measured run/)).toBeVisible();
	await expect.element(page.getByRole('heading', { name: 'Measured run ended', exact: true })).toBeVisible();
	await expect.element(page.getByText('run-a', { exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
	await page.getByRole('button', { name: 'View saved result', exact: true }).click();
	await expect.element(page.getByText(/Request accepted: End measured run/)).toBeVisible();
	current.controls.pointer.programRun = { runId: 'run-b', holdoutShare: 0.2 };
	await mounted.rerender({ ...props, runId: 'run-b' });
	await page.getByRole('button', { name: 'End measured run', exact: true }).click();
	await expect.element(page.getByText('run-b', { exact: true })).toBeVisible();
	await expect.element(page.getByText(/Request accepted: End measured run/)).not.toBeInTheDocument();
});

it('does not POST until the dialog confirms and cancel restores focus without sending', async () => {
	const posts: unknown[] = [];
	vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
		if (String(input).includes('/context')) return Response.json(context());
		if (init?.method === 'POST') posts.push(JSON.parse(String(init?.body)));
		return Response.json(acceptedControl());
	});
	render(TerminalRunConfirmation, {
		props: { clientId: 'store', kind: 'end', runId: 'run-a', role: 'principal', label: 'End measured run' }
	});
	const dialogElement = document.querySelector('dialog')!;
	expect(getComputedStyle(dialogElement).display).toBe('none');
	const opener = page.getByRole('button', { name: 'End measured run', exact: true });
	await opener.click();
	await expect.element(page.getByRole('dialog')).toBeVisible();
	await expect.element(page.getByText(/No active section tests were found/)).toBeVisible();
	const cancelButton = dialogElement.querySelector<HTMLButtonElement>('.actions > button')!;
	const confirmButton = dialogElement.querySelector<HTMLButtonElement>('.action-panel > button')!;
	expect(cancelButton.getBoundingClientRect().top).toBeLessThan(confirmButton.getBoundingClientRect().top);
	expect(cancelButton.compareDocumentPosition(confirmButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	expect(getComputedStyle(confirmButton).backgroundColor).toBe('rgb(142, 45, 29)');
	await page.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
	expect(getComputedStyle(dialogElement).display).toBe('none');
	expect(posts).toEqual([]);
	await expect.element(opener).toHaveFocus();
});

it('lists active tests from the fresh read and shows zero honestly', async () => {
	vi.spyOn(window, 'fetch').mockImplementation(async (input) => {
		if (String(input).includes('/context')) return Response.json(context([{ runId: 'section-1', testId: 'hero-test', definitionHash: 'b'.repeat(64) }]));
		return Response.json(acceptedControl());
	});
	render(TerminalRunConfirmation, {
		props: { clientId: 'store', kind: 'close', runId: 'run-a', role: 'principal', label: 'Close program run', close: { reportId: 'report-1', reviewId: 'review-1' } }
	});
	await page.getByRole('button', { name: 'Close program run', exact: true }).click();
	await expect.element(page.getByText('1 section test listed as active.')).toBeVisible();
	await expect.element(page.getByText(/saved state does not include a test name/)).toBeVisible();
	await expect.element(page.getByText('hero-test · section-1')).not.toBeVisible();
	await page.getByText('Show exact test and run IDs', { exact: true }).click();
	await expect.element(page.getByText('hero-test · section-1')).toBeVisible();
	vi.mocked(window.fetch).mockImplementation(async (input) => {
		if (String(input).includes('/context')) return Response.json(context());
		return Response.json(acceptedControl());
	});
	cleanup();
	render(TerminalRunConfirmation, {
		props: { clientId: 'store', kind: 'end', runId: 'run-a', role: 'principal', label: 'End measured run' }
	});
	await page.getByRole('button', { name: 'End measured run', exact: true }).click();
	await expect.element(page.getByText('No active section tests were found in this read.')).toBeVisible();
});

it('blocks confirmation when the fresh read does not match the run', async () => {
	vi.spyOn(window, 'fetch').mockImplementation(async (input) => {
		if (String(input).includes('/context')) {
			return Response.json(context());
		}
		return Response.json(acceptedControl());
	});
	render(TerminalRunConfirmation, {
		props: { clientId: 'store', kind: 'end', runId: 'other-run', role: 'principal', label: 'End measured run' }
	});
	await page.getByRole('button', { name: 'End measured run', exact: true }).click();
	await expect.element(page.getByText(/no longer matches this request/)).toBeVisible();
	await expect.element(page.getByRole('dialog').getByRole('button', { name: 'End measured run', exact: true })).not.toBeInTheDocument();
});

it('preserves the exact request id through unknown retry', async () => {
	const posts: unknown[] = [];
	vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
		if (String(input).includes('/context')) return Response.json(context());
		posts.push(JSON.parse(String(init?.body)));
		if (posts.length === 1) throw new Error('lost reply');
		return Response.json(acceptedControl());
	});
	render(TerminalRunConfirmation, {
		props: { clientId: 'store', kind: 'end', runId: 'run-a', role: 'principal', label: 'End measured run' }
	});
	await page.getByRole('button', { name: 'End measured run', exact: true }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'End measured run', exact: true }).click();
	await expect.element(page.getByText(/may have applied/)).toBeVisible();
	const first = posts[0] as { requestId: string };
	await page.getByRole('button', { name: 'Check current state' }).click();
	await page.getByRole('button', { name: 'Retry exact saved request' }).click();
	expect(posts).toHaveLength(2);
	expect((posts[1] as { requestId: string }).requestId).toBe(first.requestId);
});

it('closes with Escape and traps focus on phone-sized layout', async () => {
	await page.viewport(390, 844);
	vi.spyOn(window, 'fetch').mockImplementation(async (input) => {
		if (String(input).includes('/context')) return Response.json(context());
		return Response.json(acceptedControl());
	});
	render(TerminalRunConfirmation, {
		props: { clientId: 'store', kind: 'end', runId: 'run-a', role: 'principal', label: 'End measured run' }
	});
	const opener = page.getByRole('button', { name: 'End measured run', exact: true });
	await opener.click();
	await userEvent.keyboard('[Tab]');
	await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
	await userEvent.keyboard('[Escape]');
	await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
	await expect.element(opener).toHaveFocus();
});

it('renders at 200% text without horizontal overflow', async () => {
	await page.viewport(390, 844);
	document.documentElement.style.fontSize = '200%';
	vi.spyOn(window, 'fetch').mockImplementation(async (input) => {
		if (String(input).includes('/context')) return Response.json(context([{ runId: 'section-1', testId: 'hero-test', definitionHash: 'c'.repeat(64) }]));
		return Response.json(acceptedControl());
	});
	render(TerminalRunConfirmation, {
		props: { clientId: 'store', kind: 'close', runId: 'run-a', role: 'principal', label: 'Close program run', close: { reportId: 'report-1', reviewId: 'review-1' } }
	});
	await page.getByRole('button', { name: 'Close program run', exact: true }).click();
	await expect.poll(() => document.documentElement.scrollWidth - document.documentElement.clientWidth).toBe(0);
	await expect.element(page.getByText(/saved status: read/)).toBeVisible();
});


it('puts focus inside the modal before the first Tab', async () => {
 vi.spyOn(window, 'fetch').mockResolvedValue(Response.json(context()));
 render(TerminalRunConfirmation, {props: { clientId: 'store', kind: 'end', runId: 'run-a', role: 'principal', label: 'End measured run' }});
 await page.getByRole('button', { name: 'End measured run', exact: true }).click();
 await expect.element(page.getByRole('button', {name: 'Cancel', exact: true})).toHaveFocus();
});

it('keeps a pending request mounted and Escape cannot discard its receipt', async () => {
 let complete!: (value: Response) => void;
 const posts: unknown[] = [];
 vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
  if (String(input).includes('/context')) return Response.json(context());
  posts.push(JSON.parse(String(init?.body)));
  return new Promise<Response>(resolve => { complete = resolve; });
 });
 render(TerminalRunConfirmation, {props: { clientId: 'store', kind: 'end', runId: 'run-a', role: 'principal', label: 'End measured run' }});
 await page.getByRole('button', { name: 'End measured run', exact: true }).click();
 await page.getByRole('dialog').getByRole('button', {name: 'End measured run', exact: true}).click();
 await expect.element(page.getByRole('dialog')).toBeVisible();
 await userEvent.keyboard('[Escape]');
 await expect.element(page.getByRole('dialog')).toBeVisible();
 expect(posts).toHaveLength(1);
 complete(Response.json(acceptedControl()));
 await expect.element(page.getByText(/Request accepted/)).toBeVisible();
});


it('cancels a context read and ignores its late response', async () => {
 let complete!: (value: Response) => void;
 let signal: AbortSignal | null | undefined;
 const posts: unknown[] = [];
 vi.spyOn(window, 'fetch').mockImplementation(async (_input, init) => {
  if (init?.method === 'POST') { posts.push(init.body); return Response.json(acceptedControl()); }
  signal = init?.signal;
  return new Promise<Response>(resolve => { complete = resolve; });
 });
 render(TerminalRunConfirmation, {props: { clientId: 'store', kind: 'end', runId: 'run-a', role: 'principal', label: 'End measured run' }});
 await page.getByRole('button', { name: 'End measured run', exact: true }).click();
 await page.getByRole('button', {name: 'Cancel', exact: true}).click();
 expect(signal?.aborted).toBe(true);
 complete(Response.json(context()));
 expect(document.querySelector('dialog')?.open).toBe(false);
 expect(posts).toEqual([]);
});

it('bounds an unreadable context and never enables a write', async () => {
 vi.spyOn(window, 'fetch').mockImplementation(async (_input, init) => new Promise<Response>((_resolve, reject) => {
  init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {once: true});
 }));
 render(TerminalRunConfirmation, {props: { clientId: 'store', kind: 'end', runId: 'run-a', role: 'principal', label: 'End measured run' }});
 await page.getByRole('button', { name: 'End measured run', exact: true }).click();
 await expect.element(page.getByText(/Current store state could not be read/), {timeout: 7000}).toBeVisible();
 await expect.element(page.getByRole('dialog').getByRole('button', {name: 'End measured run', exact: true})).not.toBeInTheDocument();
});

it('restores an uncertain terminal request after reload even when the run has already ended', async () => {
 const posts: unknown[] = [];
 vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
  if (String(input).includes('/context')) return Response.json(context());
  posts.push(JSON.parse(String(init?.body)));
  if (posts.length === 1) throw new Error('lost response');
  return Response.json(acceptedControl());
 });
 const props = { clientId: 'store', kind: 'end', runId: 'run-a', role: 'principal', label: 'End measured run' } as const;
 const mountContext = new Map([['aisles-actor-key', () => 'principal-session-a']]);
 render(TerminalRunConfirmation, {props, context: mountContext});
 await page.getByRole('button', { name: 'End measured run', exact: true }).click();
 await page.getByRole('dialog').getByRole('button', {name: 'End measured run', exact: true}).click();
 await expect.element(page.getByText(/may have applied/)).toBeVisible();
 cleanup();
 vi.mocked(window.fetch).mockImplementation(async (input, init) => {
  if (String(input).includes('/context')) {
   const body = context();
   return Response.json({...body, controls: {...body.controls, pointer: {...body.controls.pointer, program: 'off', programRun: null}}});
  }
  posts.push(JSON.parse(String(init?.body)));
  return Response.json(acceptedControl());
 });
 render(TerminalRunConfirmation, {props: {...props, runId: null}, context: mountContext});
 await page.getByRole('button', { name: 'View request status', exact: true }).click();
 await expect.element(page.getByText(/may have applied/)).toBeVisible();
 await page.getByRole('button', {name: 'Check current state'}).click();
 await page.getByRole('button', {name: 'Retry exact saved request'}).click();
 expect(posts).toHaveLength(2); expect(posts[1]).toEqual(posts[0]);
 await expect.element(page.getByText(/Request accepted/)).toBeVisible();
});


it('does not claim End succeeded when cleanup still has an active section test',async()=>{
 vi.spyOn(window,'fetch').mockImplementation(async(input,init)=>{
  if(init?.method==='POST') {const result=acceptedControl();return Response.json({...result,state:{...result.state,pointer:{...result.state.pointer,zoneTests:[{runId:'still-active',testId:'hero-test',definitionHash:'a'.repeat(64)}]}}});}
  return Response.json(context());
 });
 render(TerminalRunConfirmation,{props:{clientId:'store',kind:'end',runId:'run-a',role:'principal',label:'End run'}});
 await page.getByRole('button',{name:'End run',exact:true}).click();
 await page.getByRole('dialog').getByRole('button',{name:'End run',exact:true}).click();
 await expect.element(page.getByRole('button',{name:'Check current state'})).toBeVisible();
 await expect.element(page.getByText(/Request accepted/)).not.toBeInTheDocument();
});

it('shows saved Close identity and unknown facts until a protected reread, then shows only fresh pointer observations', async () => {
 await page.viewport(390, 844);
 document.documentElement.style.fontSize = '200%';
 let reread = false;
 const initial = context([{ runId: 'stale-section', testId: 'stale-test', definitionHash: 'a'.repeat(64) }]);
 const current = context([{ runId: 'current-section', testId: 'current-test', definitionHash: 'b'.repeat(64) }]);
 const observed = { ...current, controls: { ...current.controls, pointer: { ...current.controls.pointer, program: 'off', programRun: null } } };
 vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
  if (String(input).includes('/context')) return Response.json(reread ? observed : initial);
  if (init?.method === 'POST') throw new Error('lost response');
  return Response.json({});
 });
 render(TerminalRunConfirmation, { props: { clientId: 'store', kind: 'close', runId: 'run-a', role: 'principal', label: 'Close program run', close: { reportId: 'report-a', reviewId: 'review-a' } } });
 await page.getByRole('button', { name: 'Close program run', exact: true }).click();
 await page.getByRole('dialog').getByRole('button', { name: 'Close program run', exact: true }).click();
 await expect.element(page.getByRole('region', { name: 'Saved request status' })).toBeVisible();
 await expect.element(page.getByText(/The run is marked closed after review/)).not.toBeInTheDocument();
 await expect.element(page.getByRole('heading', { name: 'Close request status', exact: true })).toBeVisible();
 await expect.element(page.getByText('Saved Close request for measured run', { exact: false })).toBeVisible();
 await expect.element(page.getByText(/current program, active measured run, and active section tests are unknown/)).toBeVisible();
 await expect.element(page.getByText('stale-test · stale-section')).not.toBeInTheDocument();
 reread = true;
 await page.getByRole('button', { name: 'Check current state' }).click();
	await expect.element(page.getByRole('region', { name: 'Observations from this read' })).toBeVisible();
	await expect.element(page.getByText('Off', { exact: true })).toBeVisible();
	await expect.element(page.getByText('None', { exact: true })).toBeVisible();
	await expect.element(page.getByText('1 section test listed as active.')).toBeVisible();
	await expect.element(page.getByText(/saved state does not include a test name/)).toBeVisible();
	await expect.element(page.getByText('current-test · current-section')).not.toBeVisible();
	await page.getByText('Show exact test and run IDs', { exact: true }).click();
	await expect.element(page.getByText('current-test · current-section')).toBeVisible();
	await expect.element(page.getByText('Saved Close request for measured run', { exact: false })).toBeVisible();
	await expect.element(page.getByRole('region', { name: 'Observations from this read' }).getByText('run-a', { exact: true })).toBeVisible();
	await expect.element(page.getByText(/do not show whether the saved request applied/)).toBeVisible();
	const recoveryControls=document.querySelector<HTMLElement>('.recovery-controls');
	const recoveryFacts=document.querySelector<HTMLElement>('.recovery-facts');
	expect(recoveryControls?.getBoundingClientRect().top).toBeLessThan(recoveryFacts?.getBoundingClientRect().top ?? 0);
	expect(recoveryControls!.compareDocumentPosition(recoveryFacts!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	await expect.poll(() => document.documentElement.scrollWidth - document.documentElement.clientWidth).toBe(0);
});

for (const [name, rereadBody] of [
 ['malformed', () => ({ ...context(), controls: { status: 'available', source: { source: 'test', retrievedAt: at }, pointer: null } })],
 ['empty', () => ({ ...context(), controls: { status: 'empty', source: { source: 'test', retrievedAt: at } } })],
 ['unavailable', () => ({ ...context(), controls: { status: 'unavailable', source: { source: 'test', retrievedAt: at } } })],
 ['foreign store', () => ({ ...context(), store: { clientId: 'other-store', name: 'Other', role: 'principal' } })],
 ['changed role', () => ({ ...context(), store: { clientId: 'store', name: 'Kibble & Co.', role: 'operator' } })]
] as const) {
 it(`does not expose observations or unlock retry from a ${name} reread`, async () => {
  let reread = false;
  vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
   if (String(input).includes('/context')) return Response.json(reread ? rereadBody() : context());
   if (init?.method === 'POST') throw new Error('lost response');
   return Response.json({});
  });
  render(TerminalRunConfirmation, { props: { clientId: 'store', kind: 'end', runId: 'run-a', role: 'principal', label: 'End measured run' } });
  await page.getByRole('button', { name: 'End measured run', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'End measured run', exact: true }).click();
  reread = true;
  await page.getByRole('button', { name: 'Check current state' }).click();
  await expect.element(page.getByRole('region', { name: 'Observations from this read' })).not.toBeInTheDocument();
  await expect.element(page.getByRole('button', { name: 'Retry exact saved request' })).not.toBeInTheDocument();
 });
}

it('clears protected reread observations before another read can complete', async () => {
 let reads = 0;
 let finishSecondRead!: (response: Response) => void;
 vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
  if (String(input).includes('/context')) {
   reads += 1;
   if (reads === 1) return Response.json(context());
   if (reads === 2) return Response.json(context([{ runId: 'current-section', testId: 'current-test', definitionHash: 'a'.repeat(64) }]));
   return new Promise<Response>(resolve => { finishSecondRead = resolve; });
  }
  if (init?.method === 'POST') throw new Error('lost response');
  return Response.json({});
 });
 render(TerminalRunConfirmation, { props: { clientId: 'store', kind: 'end', runId: 'run-a', role: 'principal', label: 'End measured run' } });
 await page.getByRole('button', { name: 'End measured run', exact: true }).click();
 await page.getByRole('dialog').getByRole('button', { name: 'End measured run', exact: true }).click();
 await page.getByRole('button', { name: 'Check current state' }).click();
 await expect.element(page.getByRole('region', { name: 'Observations from this read' })).toBeVisible();
 await page.getByRole('button', { name: 'Check current state' }).click();
 await expect.element(page.getByRole('region', { name: 'Observations from this read' })).not.toBeInTheDocument();
 await expect.element(page.getByRole('region', { name: 'Saved request status' })).toBeVisible();
 finishSecondRead(Response.json(context()));
});
