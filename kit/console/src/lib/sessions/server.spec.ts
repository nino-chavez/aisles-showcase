import { beforeEach, describe, expect, it, vi } from 'vitest';

const previews = vi.hoisted(() => ({
	loadPreview: vi.fn(),
	loadStoredBrandConfig: vi.fn()
}));

vi.mock('$lib/server/previews', () => previews);
const historical=vi.hoisted(()=>({loadHistoricalRender:vi.fn()}));
vi.mock('$lib/server/historical-render',()=>historical);

import { loadSessionTrace, explanationFor, parsePageView } from './server';

const clientId = 'kibble-and-co';
const memberships = [{ clientId, role: 'operator' as const }];

function pageView(overrides: Record<string, unknown> = {}) {
	return {
		at: '2026-09-29T05:38:36Z',
		pageType: 'product-detail',
		segment: 'kibble-draft-6.118.deciding',
		pointer: { tableVersion: 'kibble-draft-6', generation: 118 },
		defaultBecause: null,
		outcome: 'ok',
		responseMs: 0,
		zoneTests: [],
		...overrides
	};
}

function preview(indexPages: Array<{ pageType: string; state: string; arm: string }>) {
	return {
		kind: 'ready',
		table: { builtFrom: { configVersion: 'kibble-config-6' } },
		index: { pages: indexPages },
		pages: indexPages.map(() => ({ pageName: 'Product detail', zones: [] }))
	} as never;
}

async function load(page: Record<string, unknown>, configuration: Record<string, unknown> = {
	kind: 'ready',
	config: { intentStates: [{ id: 'deciding', label: 'Deciding' }] }
}) {
	previews.loadStoredBrandConfig.mockResolvedValue(configuration);
	const result = await loadSessionTrace({
		memberships,
		supabase: {
			rpc: vi.fn().mockResolvedValue({
				data: {
					session: {
						sessionId: 'recorded-session',
						startedAt: '2026-09-29T05:38:36Z',
						group: 'kit',
						traffic: 'synthetic',
						classified: false,
						landing: null
					},
					pageViews: [page]
				},
				error: null
			})
		}
	} as never, {} as Env, clientId, 'recorded-session');
	expect(result.kind).toBe('ready');
	if (result.kind !== 'ready') throw new Error('expected a trace');
	return result.trace.pageViews[0]!;
}

beforeEach(() => {
	historical.loadHistoricalRender.mockReset().mockResolvedValue({kind:'unavailable',reason:'history-missing-or-ambiguous'});
	previews.loadPreview.mockReset();
	previews.loadStoredBrandConfig.mockReset();
});

describe('recorded session segments', () => {
	it('does not use a table-version preview as a historical explanation', async () => {
		previews.loadPreview.mockResolvedValue(preview([{ pageType: 'product-detail', state: 'deciding', arm: 'table' }]));
		const page = await load(pageView());
		expect(previews.loadPreview).not.toHaveBeenCalled();
		expect(page.stateLabel).toBeNull();
		expect(page.stateLabelProblem).toBe('preview-unavailable');
		expect(page.explanation).toEqual({ kind: 'missing-preview' });
	});

	it('does not replace a historical explanation with a table-version preview after a later render or publication', async () => {
		previews.loadPreview.mockResolvedValue(preview([{ pageType: 'product-detail', state: 'deciding', arm: 'table' }]));
		const page = await load(pageView());
		expect(previews.loadPreview).not.toHaveBeenCalled();
		expect(page.explanation).toEqual({ kind: 'missing-preview' });
		expect(page.stateLabel).toBeNull();
		expect(page.stateLabelProblem).toBe('preview-unavailable');
	});

	it.each(['invalid', 'missing'] as const)('does not infer a historical label from a %s current table configuration', async (problem) => {
		previews.loadPreview.mockResolvedValue({ kind: 'failure', tables: [], message: 'x', configurationProblem: problem });
		const page = await load(pageView());
		expect(page.stateLabel).toBeNull();
		expect(page.stateLabelProblem).toBe('preview-unavailable');
		expect(previews.loadPreview).not.toHaveBeenCalled();
	});

	it('says a state label is unavailable because the table’s preview could not be loaded', async () => {
		previews.loadPreview.mockResolvedValue({ kind: 'failure', tables: [], message: 'x' });
		const page = await load(pageView());
		expect(previews.loadStoredBrandConfig).not.toHaveBeenCalled();
		expect(page.stateLabel).toBeNull();
		expect(page.stateLabelProblem).toBe('preview-unavailable');
	});

	it('does not use a dotted table version from the recorded pointer as a legacy preview key', async () => {
		previews.loadPreview.mockResolvedValue(preview([{ pageType: 'product-detail', state: 'deciding', arm: 'table' }]));
		const page = await load(pageView({
			segment: 'kibble.draft.6.118.deciding',
			pointer: { tableVersion: 'kibble.draft.6', generation: 118 }
		}));
		expect(previews.loadPreview).not.toHaveBeenCalled();
		expect(page.explanation.kind).toBe('missing-preview');
	});

	it('does not use the zone-test arm named by the recorded segment without exact historical render evidence', async () => {
		previews.loadPreview.mockResolvedValue(preview([{ pageType: 'product-detail', state: 'deciding', arm: 'hero-test:candidate' }]));
		const page = await load(pageView({
			segment: 'kibble-draft-6.118.deciding.run-42:candidate',
			zoneTests: [{ runId: 'run-42', testId: 'hero-test', arm: 'candidate' }]
		}));
		expect(page.explanation.kind).toBe('missing-preview');
	});

	it('treats a default segment as today’s page without loading a preview', async () => {
		const page = await load(pageView({
			segment: 'default',
			pointer: { tableVersion: null, generation: 118 },
			defaultBecause: 'program_off'
		}));
		expect(previews.loadPreview).not.toHaveBeenCalled();
		expect(page.parsedSegment).toEqual({ kind: 'default' });
		expect(page.explanation).toEqual({ kind: 'not-needed' });
	});

	it('marks an unparseable segment without trying to explain it', async () => {
		const page = await load(pageView({ segment: 'not-a-recorded-segment' }));
		expect(previews.loadPreview).not.toHaveBeenCalled();
		expect(page.parsedSegment).toBeNull();
		expect(page.explanation).toEqual({ kind: 'invalid-segment' });
	});
});

describe('exact historical page selection',()=>{
 it('selects the recorded section arm, never an ordinary or different arm',()=>{
  const page=parsePageView(pageView({segment:'kibble-draft-6.118.deciding.run-42:candidate',zoneTests:[{runId:'run-42',testId:'hero-test',arm:'candidate'}]}))!;
  const saved=preview([{pageType:'product-detail',state:'deciding',arm:'table'},{pageType:'product-detail',state:'deciding',arm:'hero-test: candidate'}]);
  expect(explanationFor(saved,page)).toMatchObject({kind:'ready'});
  expect(explanationFor(preview([{pageType:'product-detail',state:'deciding',arm:'hero-test: default'}]),page)).toEqual({kind:'missing-preview'});
 });
 it('leaves ambiguous page variants unavailable instead of selecting the first',()=>{
  const page=parsePageView(pageView())!;
  const same={pageType:'product-detail',state:'deciding',arm:'table'};
  expect(explanationFor(preview([same,same]),page)).toEqual({kind:'missing-preview'});
 });
});

it('enriches a trace from its exact historical render and preserves publication identity',async()=>{
 const publication={publicationId:'30000000-0000-4000-8000-000000000001',rawSourceSha256:'c'.repeat(64)};
 historical.loadHistoricalRender.mockResolvedValue({kind:'ready',preview:preview([{pageType:'product-detail',state:'deciding',arm:'table'}]),stateLabels:{deciding:'Saved deciding label'}});
 const page=await load(pageView({pointer:{tableVersion:'kibble-draft-6',generation:118,snapshotId:'snapshot-118',tableContentHash:'a'.repeat(64),publication}}));
 expect(page.explanation).toMatchObject({kind:'ready',pageName:'Product detail'});
 expect(page.stateLabel).toBe('Saved deciding label');
 expect(historical.loadHistoricalRender).toHaveBeenCalledWith(expect.anything(),expect.anything(),clientId,{tableVersion:'kibble-draft-6',generation:118,snapshotId:'snapshot-118',contentHash:'a'.repeat(64),publication});
 expect(previews.loadPreview).not.toHaveBeenCalled();
});
