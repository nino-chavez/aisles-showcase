import { describe, expect, it } from 'vitest';

import { loadReports } from './reports';

type Row = {
	id: string;
	as_of: string;
	run_id: string | null;
	status: string;
	kind: string;
	report: object;
};

class ReportsQuery {
	selected: string | null = null;
	filters: Array<[string, string]> = [];
	ordered: Array<[string, { ascending: boolean }]> = [];

	constructor(private readonly rows: Row[]) {}

	select(columns: string) {
		this.selected = columns;
		return this;
	}

	eq(column: string, value: string) {
		this.filters.push([column, value]);
		return this;
	}

	order(column: string, options: { ascending: boolean }) {
		this.ordered.push([column, options]);
		return Promise.resolve({ data: this.rows, error: null });
	}
}

function reportsSupabase(rows: Row[]) {
	const query = new ReportsQuery(rows);
	return {
		query,
		supabase: {
			from: (table: string) => {
				expect(table).toBe('read_reports');
				return query;
			}
		} as unknown as App.Locals['supabase']
	};
}

describe('loadReports', () => {
	it('selects run IDs and keeps only the newest run', async () => {
		const { query, supabase } = reportsSupabase([
			{ id: 'current-later', as_of: '2026-10-03T00:00:00Z', run_id: 'kibble-run-2', status: 'not_yet_decided', kind: 'running', report: {} },
			{ id: 'current-earlier', as_of: '2026-10-02T00:00:00Z', run_id: 'kibble-run-2', status: 'not_yet_decided', kind: 'running', report: {} },
			{ id: 'older', as_of: '2026-10-01T00:00:00Z', run_id: 'kibble-run-1', status: 'not_yet_decided', kind: 'running', report: {} }
		]);

		const result = await loadReports(supabase, [{ clientId: 'kibble-and-co', role: 'operator' }], 'kibble-and-co', null);

		expect(query.selected).toBe('id, as_of, status, kind, run_id, report');
		expect(query.filters).toEqual([['client_id', 'kibble-and-co']]);
		expect(query.ordered).toEqual([['as_of', { ascending: false }]]);
		expect(result).toMatchObject({
			kind: 'failure',
			selectedId: 'current-later',
			reports: [
				{ id: 'current-later', runId: 'kibble-run-2' },
				{ id: 'current-earlier', runId: 'kibble-run-2' }
			]
		});
	});
});
