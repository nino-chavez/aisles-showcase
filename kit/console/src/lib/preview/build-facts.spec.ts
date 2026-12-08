import { describe, expect, it } from 'vitest';

import { formatBuildDate } from './build-facts';

describe('formatBuildDate', () => {
	it('formats a build date with a readable date, time, and time zone', () => {
		expect(formatBuildDate('2026-09-28T21:07:00Z', 'en-US', 'America/Chicago')).toBe(
			'Sep 28, 2026, 16:07 CDT'
		);
	});

	it('keeps an absent build date explicit', () => {
		expect(formatBuildDate(undefined, 'en-US', 'America/Chicago')).toBe('Not recorded');
	});
});
