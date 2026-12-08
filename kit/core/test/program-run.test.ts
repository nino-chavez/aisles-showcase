import { describe, expect, it } from 'vitest';

import { ProgramRunSchema, SampleSizeCheckSchema } from '../src/contracts/program-run.js';

const option = { holdoutShare: 0.2, visitorsNeeded: 1_540_000, days: 185 };

const validCheck = {
  checkId: 'sample-size-1',
  clientId: 'synthetic-client',
  computedAt: '2026-09-30T10:00:00.000Z',
  computedBy: 'synthetic-principal',
  baselineRate: 0.02,
  dailyEligibleVisitors: 8_333,
  minimumDetectableLift: 0.04,
  alpha: 0.05,
  power: 0.8,
  maxDays: 365,
  options: [option],
  chosen: option,
};

const validRun = {
  runId: 'program-run-1',
  clientId: 'synthetic-client',
  checkId: 'sample-size-1',
  holdoutShare: 0.2,
  conversionWindowDays: 14,
  refundWindowDays: 30,
  startedAt: '2026-01-15',
  horizon: '2026-07-19',
  plannedReports: 7,
  launchedBy: 'synthetic-principal',
  status: 'running',
  endedAt: null,
};

describe('program run contracts', () => {
  it('accepts a strict stored sample-size check and running program run', () => {
    expect(SampleSizeCheckSchema.parse(validCheck)).toEqual(validCheck);
    expect(ProgramRunSchema.parse(validRun)).toEqual(validRun);
  });

  it('refuses unknown fields', () => {
    expect(SampleSizeCheckSchema.safeParse({ ...validCheck, extra: true }).success).toBe(false);
    expect(ProgramRunSchema.safeParse({ ...validRun, extra: true }).success).toBe(false);
  });

  it('refuses a chosen option that is not stored in options', () => {
    expect(SampleSizeCheckSchema.safeParse({ ...validCheck, chosen: { ...option, days: 184 } }).success).toBe(false);
  });

  it('refuses a share outside its range', () => {
    expect(SampleSizeCheckSchema.safeParse({ ...validCheck, options: [{ ...option, holdoutShare: 1.1 }], chosen: { ...option, holdoutShare: 1.1 } }).success).toBe(false);
  });

  it('refuses a baseline rate outside its range', () => {
    expect(SampleSizeCheckSchema.safeParse({ ...validCheck, baselineRate: -0.01 }).success).toBe(false);
  });

  it('refuses alpha and power outside their ranges', () => {
    expect(SampleSizeCheckSchema.safeParse({ ...validCheck, alpha: 0 }).success).toBe(false);
    expect(SampleSizeCheckSchema.safeParse({ ...validCheck, power: 1 }).success).toBe(false);
  });

  it('refuses a horizon that is not after the start', () => {
    expect(ProgramRunSchema.safeParse({ ...validRun, horizon: validRun.startedAt }).success).toBe(false);
  });

  it('requires endedAt to be null exactly while the run is running', () => {
    expect(ProgramRunSchema.safeParse({ ...validRun, endedAt: '2026-07-19' }).success).toBe(false);
    expect(ProgramRunSchema.safeParse({ ...validRun, status: 'read', endedAt: null }).success).toBe(false);
  });
});
