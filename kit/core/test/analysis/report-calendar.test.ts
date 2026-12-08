import { describe, expect, it } from 'vitest';

import { buildReportCalendar, isNamedIanaTimeZone, storeLocalMonthlyCutoffs } from '../../src/analysis/report-calendar.js';

describe('store-local report calendar', () => {
  it('freezes named-zone UTC boundaries across daylight saving and fractional offsets', () => {
    expect(storeLocalMonthlyCutoffs('2026-02-15T12:00:00.000Z', '2026-04-20T00:00:00.000Z', 'America/Chicago'))
      .toEqual(['2026-03-01T06:00:00.000Z', '2026-04-01T05:00:00.000Z']);
    expect(storeLocalMonthlyCutoffs('2026-01-15T00:00:00.000Z', '2026-04-20T00:00:00.000Z', 'Asia/Kathmandu'))
      .toEqual(['2026-01-31T18:15:00.000Z', '2026-02-28T18:15:00.000Z', '2026-03-31T18:15:00.000Z']);
  });

  it('uses strict interval boundaries for a launch on a boundary and a horizon on a boundary', () => {
    expect(storeLocalMonthlyCutoffs('2024-02-01T00:00:00.000Z', '2024-04-01T00:00:00.000Z', 'UTC'))
      .toEqual(['2024-03-01T00:00:00.000Z']);
    expect(buildReportCalendar('2024-01-31T23:00:00.000Z', '2024-03-01T00:00:00.000Z', 'UTC'))
      .toMatchObject({ ruleVersion: 1, timeZone: 'UTC', monthlyCutoffs: ['2024-02-01T00:00:00.000Z'] });
  });

  it('handles leap-year and year rollover boundaries', () => {
    expect(storeLocalMonthlyCutoffs('2023-12-15T00:00:00.000Z', '2024-03-15T00:00:00.000Z', 'Pacific/Auckland'))
      .toEqual(['2023-12-31T11:00:00.000Z', '2024-01-31T11:00:00.000Z', '2024-02-29T11:00:00.000Z']);
  });

  it('rejects a missing, browser-shaped, or invalid timezone instead of selecting UTC', () => {
    expect(isNamedIanaTimeZone(undefined)).toBe(false);
    expect(isNamedIanaTimeZone('GMT-5')).toBe(false);
    expect(isNamedIanaTimeZone('Not/AZone')).toBe(false);
    expect(() => storeLocalMonthlyCutoffs('2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z', 'Not/AZone')).toThrow();
  });
});
