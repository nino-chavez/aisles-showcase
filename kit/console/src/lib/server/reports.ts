import * as analysis from 'aisles-core/analysis';

import type { Membership } from './auth';
import { selectReport, type ReportsLoad, type StoredReport } from '$lib/reports/report-view';

type DatabaseRow = {
	id: string;
	as_of: string;
	run_id: string | null;
	status: string;
	kind: string;
	report: unknown;
};

function memberOf(memberships: readonly Membership[], clientId: string): boolean {
	return memberships.some((membership) => membership.clientId === clientId);
}

function validClientId(clientId: string): boolean {
	return clientId.length > 0 && !clientId.includes('/');
}

function storedReport(row: DatabaseRow): StoredReport | null {
	if (typeof row.id !== 'string' || typeof row.as_of !== 'string') return null;
	if (row.run_id !== null && typeof row.run_id !== 'string') return null;
	if (!['blocked_srm', 'not_yet_decided', 'blocked_unjoined', 'read'].includes(row.status)) return null;
	if (row.kind !== 'running' && row.kind !== 'read') return null;
	return {
		id: row.id,
		asOf: row.as_of,
		runId: row.run_id,
		status: row.status as StoredReport['status'],
		kind: row.kind,
		report: analysis.parseReadReport(row.report)
	};
}

/** Reads immutable report records only after checking the same membership boundary as Preview. */
export async function loadReports(
	supabase: App.Locals['supabase'],
	memberships: readonly Membership[],
	clientId: string,
	requestedId: string | null
): Promise<ReportsLoad> {
	if (!memberOf(memberships, clientId) || !validClientId(clientId)) return { kind: 'not-found' };
	const { data, error } = await supabase
		.from('read_reports')
		.select('id, as_of, status, kind, run_id, report')
		.eq('client_id', clientId)
		.order('as_of', { ascending: false });
	if (error || !data) {
		return { kind: 'failure', reports: [], selectedId: null, message: 'Reports are unavailable right now. No figures are shown.' };
	}
	const reports = data.flatMap((row) => {
		const parsed = storedReport(row as DatabaseRow);
		return parsed ? [parsed] : [];
	});
	const newestRun = reports.find((report) => report.runId !== null)?.runId;
	return selectReport(newestRun === undefined ? reports : reports.filter((report) => report.runId === newestRun), requestedId);
}

/** The client row has the same membership RLS boundary as the report records. */
export async function loadStoreName(supabase: App.Locals['supabase'], clientId: string): Promise<string | null> {
	const { data, error } = await supabase.from('clients').select('name').eq('id', clientId).maybeSingle();
	return error || !data || typeof data.name !== 'string' ? null : data.name;
}
