import { describe, expect, it } from 'vitest';
import type { ProgramRun } from 'aisles-core';
import { programReportSlots } from './program-report-plan';
const run = { runId:'run', clientId:'store', checkId:'check', holdoutShare:.2, conversionWindowDays:7, refundWindowDays:30, startedAt:'2026-07-16T00:00:00.000Z', horizon:'2026-10-16T00:00:00.000Z', plannedReports:2, reportCalendar:{ruleVersion:1, timeZone:'America/Chicago', monthlyCutoffs:['2026-08-01T05:00:00.000Z']}, launchedBy:'principal', status:'running', endedAt:null } satisfies ProgramRun;
describe('saved report availability', () => {
 it('keeps the saved cutoff and waits exactly through maturity', () => {
  const ready=Date.parse('2026-08-31T05:00:00.000Z');
  expect(programReportSlots(run,ready-1)[0]?.due).toBe(false);
  expect(programReportSlots(run,ready)[0]).toEqual({target:'monthly',cutoff:'2026-08-01T05:00:00.000Z',availableAt:'2026-08-31T05:00:00.000Z',due:true});
  expect(programReportSlots(run,ready+99*86400000)[0]?.cutoff).toBe(run.reportCalendar.monthlyCutoffs[0]);
 });
 it('never invents monthly slots for an older run or offers new reports after termination', () => {
  const {reportCalendar,...legacy}=run; expect(programReportSlots(legacy,Infinity).map(s=>s.target)).toEqual(['final']);
  expect(programReportSlots({...run,status:'aborted',endedAt:run.horizon},Infinity).some(s=>s.due)).toBe(false);
 });
});
