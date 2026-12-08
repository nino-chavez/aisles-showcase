import type { ProgramRun } from 'aisles-core';

export type ReportSlot = { target: 'monthly' | 'final'; cutoff: string; availableAt: string; due: boolean };
/** Dates come from the saved protected run; local browser time only disables early requests. Core remains authoritative. */
export function programReportSlots(run: ProgramRun, now: number): ReportSlot[] {
	const slot = (target: ReportSlot['target'], cutoff: string): ReportSlot => {
		const available = Date.parse(cutoff) + run.refundWindowDays * 86_400_000;
		return { target, cutoff, availableAt: new Date(available).toISOString(), due: run.status === 'running' && available <= now };
	};
	return [...(run.reportCalendar?.monthlyCutoffs ?? []).map((cutoff) => slot('monthly', cutoff)), slot('final', run.horizon)];
}
