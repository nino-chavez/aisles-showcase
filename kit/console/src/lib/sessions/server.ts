import { loadHistoricalRender } from '$lib/server/historical-render';
import { loadStoredBrandConfig, type PreviewLoad } from '$lib/server/previews';
import { parseSegmentKey } from 'aisles-core/drafts';
import type { ConfigurationProblem, SessionTrace, SessionTraceLoad, TraceLanding, TracePageView, TraceSignal } from './types';

function hasTraceRole(memberships: App.Locals['memberships'], clientId: string): boolean {
	return memberships.some((membership) =>
		membership.clientId === clientId && (membership.role === 'operator' || membership.role === 'principal')
	);
}

function record(value: unknown): Record<string, unknown> | null {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null;
}

function string(value: unknown): string | null {
	return typeof value === 'string' && value.length > 0 ? value : null;
}

function finite(value: unknown): number | null {
	const number = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
	return Number.isFinite(number) ? number : null;
}

function signals(value: unknown): TraceSignal[] {
	return Array.isArray(value) ? value.flatMap((entry) => {
		const signal = record(entry);
		if (!signal) return [];
		const id = string(signal.id) ?? string(signal.name);
		const signalValue = string(signal.value);
		return id && signalValue ? [{ id, value: signalValue, meaning: null }] : [];
	}) : [];
}

function zoneTests(value: unknown): TracePageView['zoneTests'] {
	return Array.isArray(value) ? value.flatMap((entry) => {
		const zoneTest = record(entry);
		const runId = string(zoneTest?.runId);
		const testId = string(zoneTest?.testId);
		const arm = string(zoneTest?.arm);
		return runId && testId && (arm === 'candidate' || arm === 'default') ? [{ runId, testId, arm }] : [];
	}) : [];
}

function parseLanding(value: unknown): TraceLanding {
	const landing = record(value);
	if (!landing) return { kind: 'unreadable' };
	const configVersion = string(landing.configVersion);
	const provider = record(landing.provider);
	const providerId = string(provider?.id);
	const providerVersion = string(provider?.version);
	const latencyMs = finite(landing.latencyMs);
	const outcome = string(landing.outcome);
	if (!configVersion || !providerId || !providerVersion || latencyMs === null || !outcome) {
		return { kind: 'unreadable' };
	}
	const facts = {
		signals: signals(landing.signals),
		configVersion,
		provider: { id: providerId, version: providerVersion },
		latencyMs
	};
	if (outcome === 'timeout' || outcome === 'error' || outcome === 'budget_refused') {
		return { kind: 'failed', outcome, ...facts };
	}
	if (outcome !== 'ok') return { kind: 'unreadable' };
	const state = string(landing.state);
	const certainty = finite(landing.certainty);
	const probabilityRecord = record(landing.probabilities);
	if (!state || certainty === null || certainty < 0 || certainty > 1 || !probabilityRecord) {
		return { kind: 'unreadable' };
	}
	const probabilities = Object.entries(probabilityRecord).flatMap(([probabilityState, raw]) => {
		const probability = finite(raw);
		return probability !== null && probability >= 0 && probability <= 1
			? [{ state: probabilityState, probability }]
			: [];
	}).sort((left, right) => right.probability - left.probability || left.state.localeCompare(right.state));
	if (probabilities.length === 0) return { kind: 'unreadable' };
	return {
		kind: 'classified',
		state,
		probabilities,
		certainty,
		unclearBelow: null,
		stateLabels: {},
		...facts
	};
}

export function parsePageView(value: unknown): TracePageView | null {
	const page = record(value);
	if (!page) return null;
	const at = string(page.at);
	const pageType = string(page.pageType);
	const segment = string(page.segment);
	const responseMs = finite(page.responseMs);
	const outcome = string(page.outcome);
	if (!at || !pageType || !segment || responseMs === null || !outcome) return null;
	const pointer = record(page.pointer);
	const pointerTableVersion = string(pointer?.tableVersion);
	const pointerContentHash = string(pointer?.tableContentHash);
	const publication = record(pointer?.publication);
	const publicationId = string(publication?.publicationId), rawSourceSha256 = string(publication?.rawSourceSha256);
	const generation = finite(pointer?.generation);
	const parsedSegment = segment === 'default'
		? parseSegmentKey(segment, { tableVersion: pointerTableVersion, generation: generation ?? 0 })
		: generation !== null && Number.isInteger(generation) && generation >= 0
			? parseSegmentKey(segment, { tableVersion: pointerTableVersion, generation })
			: null;
	return {
		at,
		pageType,
		segment,
		tableVersion: parsedSegment?.kind === 'kit' ? parsedSegment.tableVersion : pointerTableVersion,
		pointerContentHash,
		pointerSnapshotId: string(pointer?.snapshotId),
		pointerPublication: publicationId && rawSourceSha256 ? {publicationId,rawSourceSha256} : null,
		parsedSegment,
		stateLabel: null,
		stateLabelProblem: null,
		zoneTests: zoneTests(page.zoneTests),
		defaultBecause: string(page.defaultBecause),
		outcome,
		responseMs,
		explanation: { kind: 'not-needed' }
	};
}

function parseTrace(value: unknown, requestedSession: string): SessionTrace | null {
	const root = record(value);
	const session = record(root?.session);
	const sessionId = string(session?.sessionId);
	const startedAt = string(session?.startedAt);
	if (!root || !session || sessionId !== requestedSession || !startedAt || !Array.isArray(root.pageViews)) {
		return null;
	}
	const landingValue = session.landing;
	return {
		sessionId,
		startedAt,
		group: session.group === 'kit' || session.group === 'control' ? session.group : null,
		traffic: session.traffic === 'shopper' || session.traffic === 'synthetic' || session.traffic === 'simulated' ? session.traffic : null,
		classified: session.classified === true,
		landing: landingValue === null || landingValue === undefined ? null : parseLanding(landingValue),
		configurationProblem: null,
		pageViews: root.pageViews.flatMap((page) => parsePageView(page) ?? [])
	};
}

function withConfiguration(trace: SessionTrace, preview: Awaited<ReturnType<typeof loadStoredBrandConfig>>): SessionTrace {
	if (!trace.landing || trace.landing.kind === 'unreadable') return trace;
	if (preview.kind !== 'ready') return { ...trace, configurationProblem: preview.kind === 'invalid' ? 'invalid' : 'missing' };
	const meanings = new Map(preview.config.signals.map((signal) => [signal.id, signal.meaning]));
	const enrichedSignals = trace.landing.signals.map((signal) => ({
		...signal,
		meaning: meanings.get(signal.id) ?? null
	}));
	if (trace.landing.kind === 'failed') {
		return { ...trace, landing: { ...trace.landing, signals: enrichedSignals } };
	}
	return {
		...trace,
		landing: {
			...trace.landing,
			signals: enrichedSignals,
			unclearBelow: preview.config.unclearBelow,
			stateLabels: Object.fromEntries(preview.config.intentStates.map((state) => [state.id, state.label]))
		}
	};
}

function previewArm(page: TracePageView): string | null {
	if (page.parsedSegment?.kind !== 'kit') return null;
	if (page.parsedSegment.zoneTestArms.length === 0) return 'table';
	if (page.parsedSegment.zoneTestArms.length !== 1) return null;
	const [{ runId, arm }] = page.parsedSegment.zoneTestArms;
	const matches = page.zoneTests.filter((zoneTest) => zoneTest.runId === runId && zoneTest.arm === arm);
	return matches.length === 1 ? `${matches[0]!.testId}: ${arm}` : null;
}

export function explanationFor(preview: PreviewLoad, page: TracePageView): TracePageView['explanation'] {
	const parsedSegment = page.parsedSegment;
	if (parsedSegment === null) return { kind: 'invalid-segment' };
	if (parsedSegment.kind === 'default') return { kind: 'not-needed' };
	if (preview.kind !== 'ready') return { kind: 'missing-preview' };
	const arm = previewArm(page);
	if (arm === null) return { kind: 'missing-preview' };
	const candidates = preview.index.pages
		.map((entry, index) => ({ entry, explanation: preview.pages[index]! }))
		.filter(({ entry }) => entry.pageType === page.pageType && entry.state === parsedSegment.state && entry.arm === arm);
	const selected = candidates.length === 1 ? candidates[0] : null;
	return selected
		? { kind: 'ready', pageName: selected.explanation.pageName, zones: selected.explanation.zones }
		: { kind: 'missing-preview' };
}

async function withExplanations(trace: SessionTrace, locals: App.Locals, env: Env | undefined, clientId: string): Promise<SessionTrace> {
 const requests=new Map<string,ReturnType<typeof loadHistoricalRender>>();
 const historical=await Promise.all(trace.pageViews.map(page=>{
  if(page.parsedSegment?.kind!=='kit') return null;
  const pointer={snapshotId:page.pointerSnapshotId??null,tableVersion:page.parsedSegment.tableVersion,generation:page.parsedSegment.generation,contentHash:page.pointerContentHash??null,publication:page.pointerPublication??null};
  const key=JSON.stringify(pointer);
  if(!requests.has(key)) requests.set(key,loadHistoricalRender(locals,env,clientId,pointer));
  return requests.get(key)!;
 }));
 return {...trace,pageViews:trace.pageViews.map((page,index)=>{
  const parsed=page.parsedSegment;
  if(!parsed) return {...page,explanation:{kind:'invalid-segment' as const}};
  if(parsed.kind==='default') return page;
  const loaded=historical[index];
  if(loaded?.kind!=='ready') return {...page,stateLabel:null,stateLabelProblem:'preview-unavailable' as const,explanation:{kind:'missing-preview' as const}};
  return {...page,stateLabel:loaded.stateLabels[parsed.state]??null,stateLabelProblem:loaded.stateLabels[parsed.state]?null:'missing' as const,explanation:explanationFor(loaded.preview,page)};
 })};
}

export async function loadSessionTrace(
	locals: App.Locals,
	env: Env | undefined,
	clientId: string,
	sessionId: string
): Promise<SessionTraceLoad> {
	if (!hasTraceRole(locals.memberships, clientId)) return { kind: 'not-found' };
	const result = await locals.supabase.rpc('session_trace', {
		target_client: clientId,
		target_session: sessionId
	});
	if (result.error) return { kind: 'failure', message: 'This session trace could not be loaded. Try again.' };
	let trace = parseTrace(result.data, sessionId);
	if (!trace) return { kind: 'not-found' };
	if (trace.landing && trace.landing.kind !== 'unreadable') {
		const config = env
			? await loadStoredBrandConfig(env, locals.memberships, clientId, trace.landing.configVersion)
			: { kind: 'missing' as const };
		trace = withConfiguration(trace, config);
	}
	trace = await withExplanations(trace, locals, env, clientId);
	return { kind: 'ready', trace };
}
