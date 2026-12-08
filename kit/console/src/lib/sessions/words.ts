export type CertaintyBand = 'not sure' | 'somewhat sure' | 'fairly sure' | 'very sure';

export function humanizeId(value: string): string {
	return value
		.split(/[-_]/)
		.filter(Boolean)
		.map((part) => part[0]!.toUpperCase() + part.slice(1))
		.join(' ');
}

export function certaintyBand(certainty: number): CertaintyBand {
	if (certainty < 0.5) return 'not sure';
	if (certainty < 0.75) return 'somewhat sure';
	if (certainty < 0.9) return 'fairly sure';
	return 'very sure';
}

export function landingOutcomeWords(outcome: string): string {
	switch (outcome) {
		case 'ok':
			return 'classification completed';
		case 'timeout':
			return 'classification did not finish in time';
		case 'error':
			return 'classification failed';
		case 'budget_refused':
			return 'the budget guard refused the call';
		default:
			return 'classification did not return a usable result';
	}
}

export function defaultBecauseWords(reason: string): string {
	switch (reason) {
		case 'control':
			return 'this visitor was in the control group';
		case 'program_off':
			return 'the program was off';
		case 'zone_off':
			return 'the page’s configurable sections were off';
		case 'no_table':
			return 'no published table was available yet';
		case 'timeout':
			return 'classification did not finish in time';
		case 'breaker_open':
			return 'classification was paused after repeated failures';
		case 'unclear':
			return 'the landing state was unclear';
		case 'stale_pointer':
			return 'the stored table pointer was out of date';
		case 'cold_start':
			return 'the store had not loaded the program state yet';
		case 'refresh_failed':
			return 'the store could not read the program state';
		case 'refresh_timeout':
			return 'reading the program state took too long';
		default:
			return 'the kit could not safely choose a page';
	}
}

export function certaintyAgainstThreshold(certainty: number, threshold: number): string {
	if (certainty < threshold) {
		return `${certainty.toFixed(2)} was below the ${threshold.toFixed(2)} unclear threshold.`;
	}
	return `${certainty.toFixed(2)} met the ${threshold.toFixed(2)} unclear threshold.`;
}
