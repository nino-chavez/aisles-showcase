import { describe, expect, it } from 'vitest';

import { certaintyBand, defaultBecauseWords, landingOutcomeWords } from './words';

describe('session trace wording', () => {
	it('maps every recorded default reason into operator language', () => {
		expect(Object.fromEntries([
			'control',
			'program_off',
			'zone_off',
			'no_table',
			'timeout',
			'breaker_open',
			'unclear',
			'stale_pointer',
			'cold_start',
			'refresh_failed',
			'refresh_timeout'
		].map((reason) => [reason, defaultBecauseWords(reason)]))).toEqual({
			control: 'this visitor was in the control group',
			program_off: 'the program was off',
			zone_off: 'the page’s configurable sections were off',
			no_table: 'no published table was available yet',
			timeout: 'classification did not finish in time',
			breaker_open: 'classification was paused after repeated failures',
			unclear: 'the landing state was unclear',
			stale_pointer: 'the stored table pointer was out of date',
			cold_start: 'the store had not loaded the program state yet',
			refresh_failed: 'the store could not read the program state',
			refresh_timeout: 'reading the program state took too long'
		});
	});

	it('maps every landing outcome into operator language', () => {
		expect(Object.fromEntries(['ok', 'timeout', 'error', 'budget_refused'].map((outcome) => [
			outcome,
			landingOutcomeWords(outcome)
		]))).toEqual({
			ok: 'classification completed',
			timeout: 'classification did not finish in time',
			error: 'classification failed',
			budget_refused: 'the budget guard refused the call'
		});
	});

	it('names every certainty band, including the boundaries', () => {
		expect([
			certaintyBand(0),
			certaintyBand(0.49),
			certaintyBand(0.5),
			certaintyBand(0.74),
			certaintyBand(0.75),
			certaintyBand(0.82),
			certaintyBand(0.89),
			certaintyBand(0.9),
			certaintyBand(1)
		]).toEqual([
			'not sure',
			'not sure',
			'somewhat sure',
			'somewhat sure',
			'fairly sure',
			'fairly sure',
			'fairly sure',
			'very sure',
			'very sure'
		]);
	});
});

