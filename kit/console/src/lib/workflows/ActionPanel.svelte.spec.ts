import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import ActionPanel from './ActionPanel.svelte';

afterEach(() => { cleanup(); sessionStorage.clear(); vi.restoreAllMocks(); });

it('requires a protected re-read before retrying the exact saved action', async () => {
	const command = { action: 'programOn', requestId: 'saved-request', expectedSnapshotId: 'snapshot-a' };
	const calls: unknown[] = [];
	vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
		if (String(input).includes('/context')) return Response.json({ store: { clientId: 'store', name: 'Synthetic store', role: 'operator' }, storeRead: { source: 'test' }, storefrontObservation: { status: 'not_observed' }, controls: { status: 'empty', source: { source: 'test', retrievedAt: '2026-10-06T00:00:00.000Z' } } });
		calls.push(JSON.parse(String(init?.body)));
		if (calls.length === 1) throw new Error('lost reply');
		return Response.json({ ok: true });
	});
	render(ActionPanel, { props: { clientId: 'store', endpoint: '/stores/store/controls', contextEndpoint: '/api/stores/store/context', label: 'Turn program on', command } });
	await page.getByRole('button', { name: 'Turn program on' }).click();
	await expect.element(page.getByText(/may have applied/)).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Retry exact saved request' })).not.toBeInTheDocument();
	await page.getByRole('button', { name: 'Check current state' }).click();
	await page.getByRole('button', { name: 'Retry exact saved request' }).click();
	expect(calls).toEqual([command, command]);
	await expect.element(page.getByText(/Request accepted:/)).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Turn program on' })).toBeDisabled();
});

for (const readback of [{}, { store: { clientId: 'other-store' } }]) {
 it('does not unlock a retry from malformed or foreign protected state', async () => {
  vi.spyOn(window, 'fetch').mockImplementation(async (input) => {
   if (String(input).includes('/context')) return Response.json(readback);
   throw new Error('lost reply');
  });
  render(ActionPanel, { props: { clientId: 'store', endpoint:'/stores/store/controls', contextEndpoint:'/api/stores/store/context', label:'Send request', command:{requestId:'original'} } });
  await page.getByRole('button',{name:'Send request'}).click();
  await page.getByRole('button',{name:'Check current state'}).click();
  await expect.element(page.getByRole('button',{name:'Retry exact saved request'})).not.toBeInTheDocument();
 });
}

it('recovers the exact uncertain request after reload and keeps it scoped to its actor', async () => {
 const calls:unknown[]=[];
 const valid={store:{clientId:'store',name:'Synthetic',role:'operator'},storeRead:{source:'test'},storefrontObservation:{status:'not_observed'},controls:{status:'empty',source:{source:'test',retrievedAt:'2026-10-06T00:00:00Z'}}};
 vi.spyOn(window,'fetch').mockImplementation(async(input,init)=>{if(String(input).includes('/context'))return Response.json(valid);calls.push(JSON.parse(String(init?.body)));if(calls.length===1)throw new Error('lost reply');return Response.json({ok:true});});
 const props={clientId:'store',actorKey:'actor-a',endpoint:'/stores/store/controls',contextEndpoint:'/api/stores/store/context',label:'Send',command:{action:'programOn',requestId:'original'}};
 render(ActionPanel,{props:props as never});await page.getByRole('button',{name:'Send',exact:true}).click();await expect.element(page.getByText(/may have applied/)).toBeVisible();cleanup();
 render(ActionPanel,{props:{...props,actorKey:'actor-b'} as never});await expect.element(page.getByRole('button',{name:'Check current state'})).not.toBeInTheDocument();cleanup();
 render(ActionPanel,{props:{...props,command:{...props.command,requestId:'new-after-reload'}} as never});await expect.element(page.getByRole('button',{name:'Check current state'})).toBeVisible();
 await page.getByRole('button',{name:'Check current state'}).click();await page.getByRole('button',{name:'Retry exact saved request'}).click();expect(calls).toEqual([props.command,props.command]);
});

it('sends nested reactive copy data and preserves the exact retry payload', async () => {
 const calls:unknown[]=[];
 const variant=new Proxy({id:'copy-a',text:'Exact reviewed text',slot:{pageType:'home',zoneId:'hero',slotId:'headline'}},{});
 const command={action:'submit',requestId:'copy-request',variant};
 vi.spyOn(window,'fetch').mockImplementation(async(_input,init)=>{calls.push(JSON.parse(String(init?.body)));return Response.json({ok:true});});
 render(ActionPanel,{props:{clientId:'store',actorKey:'actor',endpoint:'/stores/store/copy',contextEndpoint:'/api/stores/store/context',label:'Submit copy',command}});
 await page.getByRole('button',{name:'Submit copy'}).click();
 await expect.poll(()=>calls,{timeout:1000}).toEqual([{action:'submit',requestId:'copy-request',variant:{id:'copy-a',text:'Exact reviewed text',slot:{pageType:'home',zoneId:'hero',slotId:'headline'}}}]);
});

it('retains a partially applied Close across reload and retries its exact request after a protected read', async () => {
	const command = { action: 'finalClose', requestId: 'close-original', runId: 'run-a', expectedSnapshotId: 'snapshot-a', reportId: 'report-a', reviewId: 'review-a' };
	const calls: unknown[] = [];
	const valid = { store: { clientId: 'store', name: 'Synthetic store', role: 'principal' }, storeRead: { source: 'test' }, storefrontObservation: { status: 'not_observed' }, controls: { status: 'empty', source: { source: 'test', retrievedAt: '2026-10-09T00:00:00Z' } } };
	vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
		if (String(input).includes('/context')) return Response.json(valid);
		calls.push(JSON.parse(String(init?.body)));
		return calls.length === 1 ? Response.json({ ok: false, reason: 'end_run_coordination_unavailable' }, { status: 409 }) : Response.json({ ok: true });
	});
	const props = { actorKey: 'principal-a', clientId: 'store', recoveryScope: 'close:run-a', endpoint: '/stores/store/controls', contextEndpoint: '/api/stores/store/context', label: 'Close program run', command };
	render(ActionPanel, { props });
	await page.getByRole('button', { name: 'Close program run', exact: true }).click();
	await expect.element(page.getByText(/may have applied/)).toBeVisible();
	expect(sessionStorage.length).toBe(1);
	cleanup();
	render(ActionPanel, { props: { ...props, command: { ...command, requestId: 'new-after-reload' } } });
	await expect.element(page.getByRole('button', { name: 'Retry exact saved request' })).not.toBeInTheDocument();
	await page.getByRole('button', { name: 'Check current state' }).click();
	await page.getByRole('button', { name: 'Retry exact saved request' }).click();
	expect(calls).toEqual([command, command]);
	await expect.element(page.getByText(/Request accepted:/)).toBeVisible();
	expect(sessionStorage.length).toBe(0);
});
