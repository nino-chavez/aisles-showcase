import { describe, expect, it, vi } from 'vitest';
import { readWithinDeadline, READ_DEADLINE_EXPIRED } from './read-deadline';

describe('protected read admission', () => {
	it('does not accumulate unlimited SDK work after callers time out, then recovers on settlement', async () => {
		let release!: () => void;
		const pending = new Promise<void>(resolve => { release = resolve; });
		const read = vi.fn(() => pending);
		const values = await Promise.all(Array.from({ length: 40 }, () => readWithinDeadline(read, { timeoutMs: 1 })));
		expect(values.every(value => value === READ_DEADLINE_EXPIRED)).toBe(true);
		expect(read.mock.calls.length).toBeLessThanOrEqual(32);
		expect(await readWithinDeadline(read, { timeoutMs: 1 })).toBe(READ_DEADLINE_EXPIRED);
		expect(read.mock.calls.length).toBeLessThanOrEqual(32);
		release(); await pending; await new Promise(resolve => setTimeout(resolve, 0));
		expect(await readWithinDeadline(async () => 'recovered')).toBe('recovered');
	});
});
