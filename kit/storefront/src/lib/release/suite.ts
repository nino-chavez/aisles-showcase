import { kibbleReleaseSuite } from '../brands/kibble/release-suite.ts';
import { kettlewickReleaseSuite } from '../brands/kettlewick/release-suite.ts';
import { openhourReleaseSuite } from '../brands/openhour/release-suite.ts';

export const releaseSuiteBrandIds = ['kibble', 'kettlewick', 'openhour'] as const;
export type ReleaseSuiteBrandId = (typeof releaseSuiteBrandIds)[number];

export type SmokeRoute = { path: string; status: number; title?: string };
export type EquivalenceCase = {
	path: string;
	golden: string;
	session: 'signed-out' | 'demo-signed-in';
};

export type ReleaseSuiteDefinition = {
	brand: ReleaseSuiteBrandId;
	clientId: string;
	timingRoutes: readonly string[];
	smokeRoutes: readonly SmokeRoute[];
	equivalenceCases: readonly EquivalenceCase[];
	productPath: string;
	relatedHeading: string;
	relatedHeadingSelector: string;
	segmentMarkerSelector: string;
	defaultSegmentMarker: string;
	renderedDocument: { header: string; main: string; footer: string };
};

export const releaseSuites: Record<ReleaseSuiteBrandId, ReleaseSuiteDefinition> = {
	kibble: kibbleReleaseSuite,
	kettlewick: kettlewickReleaseSuite,
	openhour: openhourReleaseSuite
};

export function getReleaseSuite(brand: ReleaseSuiteBrandId): ReleaseSuiteDefinition {
	return releaseSuites[brand];
}

export function parseReleaseSuiteArguments(args: readonly string[]): { brand: ReleaseSuiteBrandId } {
	const index = args.indexOf('--brand');
	if (index < 0) return { brand: 'kibble' };
	const value = args[index + 1];
	if (!releaseSuiteBrandIds.includes(value as ReleaseSuiteBrandId)) {
		throw new Error(`Invalid --brand value: ${value ?? '(missing)'}. Expected kibble, kettlewick, or openhour.`);
	}
	return { brand: value as ReleaseSuiteBrandId };
}
