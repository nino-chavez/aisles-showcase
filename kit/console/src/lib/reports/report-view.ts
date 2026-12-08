import type * as analysis from 'aisles-core/analysis';

export type StoredReport = {
	id: string;
	asOf: string;
	runId: string | null;
	status: analysis.ReadReport['status'];
	kind: 'running' | 'read';
	report: analysis.ReadReport | null;
};

export type ReportsLoad =
	| { kind: 'not-found' }
	| { kind: 'empty' }
	| { kind: 'failure'; reports: StoredReport[]; selectedId: string | null; message: string }
	| { kind: 'ready'; reports: StoredReport[]; selectedId: string; report: analysis.ReadReport };

export function selectReport(reports: StoredReport[], requestedId: string | null): ReportsLoad {
	if (reports.length === 0) return { kind: 'empty' };
	const selected = reports.find((report) => report.id === requestedId) ?? reports[0]!;
	if (!selected.report) {
		return {
			kind: 'failure',
			reports,
			selectedId: selected.id,
			message: 'This stored report cannot be read. It may be corrupt or from an unknown core version. No figures are shown.'
		};
	}
	return { kind: 'ready', reports, selectedId: selected.id, report: selected.report };
}
