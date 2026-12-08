import type { ParsedSegmentKey } from 'aisles-core/drafts';

export const SESSION_WINDOWS = {
	'1h': { label: '1 hour', milliseconds: 60 * 60 * 1_000 },
	'24h': { label: '24 hours', milliseconds: 24 * 60 * 60 * 1_000 },
	'7d': { label: '7 days', milliseconds: 7 * 24 * 60 * 60 * 1_000 }
} as const;

export type SessionWindow = keyof typeof SESSION_WINDOWS;

export type RecentSession = {
	sessionId: string;
	startedAt: string;
	group: 'kit' | 'control' | null;
	traffic: 'shopper' | 'synthetic' | 'simulated' | null;
	landingState: string | null;
	landingOutcome: string | null;
	certainty: number | null;
	classified: boolean;
	tableVersion: string | null;
	pageViews: number;
};

export type RecentSessionsLoad =
	| { kind: 'not-found' }
	| { kind: 'failure'; message: string }
	| { kind: 'ready'; rows: RecentSession[]; window: SessionWindow };

export type TraceSignal = {
	id: string;
	value: string;
	meaning: string | null;
};

type LandingFacts = {
	signals: TraceSignal[];
	configVersion: string;
	provider: { id: string; version: string };
	latencyMs: number;
};

/** missing: nothing is stored under that version. invalid: it is stored but cannot be read or is misfiled. */
export type ConfigurationProblem = 'missing' | 'invalid';

export type TraceLanding =
	| (LandingFacts & {
			kind: 'classified';
			state: string;
			probabilities: Array<{ state: string; probability: number }>;
			certainty: number;
			unclearBelow: number | null;
			stateLabels: Record<string, string>;
	  })
	| (LandingFacts & { kind: 'failed'; outcome: 'timeout' | 'error' | 'budget_refused' })
	| { kind: 'unreadable' };

type TraceZone = Extract<import('$lib/server/previews').PreviewLoad, { kind: 'ready' }>['pages'][number]['zones'][number];

export type TracePageView = {
	at: string;
	pageType: string;
	segment: string;
	tableVersion: string | null;
	/** Saved with the shopper response when the adapter could prove the table bytes. */
	pointerContentHash?: string | null;
	pointerSnapshotId?: string | null;
	pointerPublication?: {publicationId:string;rawSourceSha256:string} | null;
	parsedSegment: ParsedSegmentKey | null;
	stateLabel: string | null;
	/** Why stateLabel is null on a kit page view: its table's preview or stored configuration could not be used. */
	stateLabelProblem: ConfigurationProblem | 'preview-unavailable' | null;
	zoneTests: Array<{ runId: string; testId: string; arm: 'candidate' | 'default' }>;
	defaultBecause: string | null;
	outcome: string;
	responseMs: number;
	explanation:
		| { kind: 'not-needed' }
		| { kind: 'invalid-segment' }
		| { kind: 'missing-preview' }
		| { kind: 'ready'; pageName: string; zones: TraceZone[] };
};

export type SessionTrace = {
	sessionId: string;
	startedAt: string;
	group: 'kit' | 'control' | null;
	traffic: 'shopper' | 'synthetic' | 'simulated' | null;
	classified: boolean;
	landing: TraceLanding | null;
	/** Why the landing's stored configuration could not be used, or null when it was. */
	configurationProblem: ConfigurationProblem | null;
	pageViews: TracePageView[];
};

export type SessionTraceLoad =
	| { kind: 'not-found' }
	| { kind: 'failure'; message: string }
	| { kind: 'ready'; trace: SessionTrace };
