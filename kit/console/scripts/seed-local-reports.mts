import postgres from 'postgres';
import * as analysis from 'aisles-core/analysis';

type OperatorAuditRow = Parameters<typeof analysis.computeDelivery>[0]['history'][number];

const args = new Map<string, string>();
for (let index = 2; index < process.argv.length; index += 2) {
	const key = process.argv[index];
	const value = process.argv[index + 1];
	if (!key?.startsWith('--') || !value) throw new Error('Usage: npx tsx scripts/seed-local-reports.mts --client <client-id> --user <auth-user-uuid> [--blocked-client <client-id>]');
	args.set(key.slice(2), value);
}

const clientId = args.get('client');
const userId = args.get('user');
const blockedClientId = args.get('blocked-client') ?? `${clientId ?? 'local'}-blocked`;
if (!clientId || !userId) throw new Error('Both --client and --user are required.');

const databaseUrl = process.env.LOCAL_SUPABASE_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const host = new URL(databaseUrl).hostname;
if (host !== '127.0.0.1' && host !== 'localhost') throw new Error(`Refusing to seed a non-local database host: ${host}`);

const sql = postgres(databaseUrl, { max: 1 });
const config = { holdoutShare: 0.1, conversionWindowDays: 7, refundWindowDays: 30, horizon: '2026-05-01' };

function program(kitConvertersPerThousand: number, kitPerDay = 900, controlPerDay = 100) {
	const visitors: analysis.ReadVisitor[] = [];
	const orders: analysis.ReadOrder[] = [];
	let kitIndex = 0;
	let controlIndex = 0;
	for (let at = Date.parse('2026-01-01T00:00:00.000Z'); at < Date.parse('2026-05-01T00:00:00.000Z'); at += 86_400_000) {
		for (const [group, count] of [['kit', kitPerDay], ['control', controlPerDay]] as const) {
			for (let index = 0; index < count; index += 1) {
				const groupIndex = group === 'kit' ? kitIndex++ : controlIndex++;
				const visitorHash = `local-report-${kitConvertersPerThousand}-${group}-${groupIndex}`;
				visitors.push({ visitorHash, group, groupsSeen: 1, entryAt: new Date(at).toISOString(), cartLinks: 1 });
				const perThousand = group === 'kit' ? kitConvertersPerThousand : 20;
				const converts = (groupIndex * 7_919) % 1_000 < perThousand;
				if (converts) orders.push({ visitorHash, group, placedAt: new Date(at + 172_800_000).toISOString(), value: 30 + ((groupIndex * 17) % 45), currency: 'USD', status: 'matured', maturesAt: new Date(at + 3_110_400_000).toISOString() });
			}
		}
	}
	return { visitors, orders };
}

function read(asOf: string, source = program(23), includeDiagnostics = true) {
	const base = analysis.computeRead({ asOf, config, currency: 'USD', plannedReports: 4, ...source });
	if (!includeDiagnostics) return base;
	const period = { startedAt: '2026-01-01T00:00:00.000Z', cutoff: analysis.readCutoff(asOf, config) };
	// Generated local rows for the rendered reports; they are not store observations.
	const exposures = source.visitors.map((visitor, index) => ({
		visitorHash: visitor.visitorHash,
		group: visitor.group,
		responseMs: 65 + (index % 180),
		cacheStatus: index % 4 === 0 ? 'miss' as const : 'hit' as const,
		outcome: index % 97 === 0 ? 'error' as const : 'ok' as const,
		defaultBecause: visitor.group === 'control' ? 'control' as const : index % 13 === 0 ? 'timeout' as const : null,
		at: visitor.entryAt
	}));
	const history: OperatorAuditRow[] = [
		{ seq: 1, clientId: 'generated-local', at: '2025-12-31T00:00:00.000Z', actor: 'local seed', action: 'launch' as const, args: { runId: 'kibble-run-1' }, fromSnapshotId: null, toSnapshotId: null, outcome: 'applied' as const },
		{ seq: 2, clientId: 'generated-local', at: '2026-01-01T00:00:00.000Z', actor: 'local seed', action: 'setProgram' as const, args: { program: 'on' }, fromSnapshotId: null, toSnapshotId: null, outcome: 'applied' as const },
		{ seq: 3, clientId: 'generated-local', at: '2026-03-15T00:00:00.000Z', actor: 'local seed', action: 'publish' as const, args: { tableVersion: 'local-2' }, fromSnapshotId: null, toSnapshotId: null, outcome: 'applied' as const },
		{ seq: 4, clientId: 'generated-local', at: '2026-04-26T00:00:00.000Z', actor: 'local seed', action: 'setProgram' as const, args: { program: 'off' }, fromSnapshotId: null, toSnapshotId: null, outcome: 'applied' as const }
	];
	return analysis.computeRead({
		asOf,
		config,
		currency: 'USD',
		plannedReports: 4,
		...source,
		// Generated: the first 40 kit and 5 holdout visitors stand in for signed-in customers seen on two devices.
		multiDeviceVisitorHashes: [
			...source.visitors.filter((visitor) => visitor.group === 'kit').slice(0, 40),
			...source.visitors.filter((visitor) => visitor.group === 'control').slice(0, 5)
		].map((visitor) => visitor.visitorHash),
		delivery: analysis.computeDelivery({ exposures, history, period }),
		cost: analysis.computeCost({
			landings: source.visitors.map((_, index) => ({ landing: { outcome: index % 211 === 0 ? 'budget_refused' as const : 'ok' as const, usage: { inputTokens: 120 + (index % 40), outputTokens: 40 + (index % 20) } } })),
			reclassifications: source.visitors.filter((_, index) => index % 20 === 0).map((_, index) => ({ usage: { inputTokens: 70 + (index % 20), outputTokens: 30 + (index % 10) } })),
			visitors: base.arms.kit.n + base.arms.control.n
		}),
		trust: analysis.computeTrust({ history, startedAt: period.startedAt, cutoff: period.cutoff, approvedCopySet: { version: 'local-generated-copy', reviewByDates: ['2026-04-15T00:00:00.000Z'] } })
	});
}

async function assertMember(id: string) {
	const rows = await sql<{ id: string }[]>`select client_id as id from public.memberships where user_id = ${userId}::uuid and client_id = ${id}`;
	if (rows.length !== 1) throw new Error(`The local user ${userId} needs a membership for ${id} before seeding.`);
}

async function insert(client: string, runId: string, kind: 'running' | 'read', report: analysis.ReadReport) {
	await sql`
		insert into public.read_reports (client_id, run_id, kind, as_of, status, config_version, planned_reports, core_version, report, computed_by)
		values (${client}, ${runId}, ${kind}, ${report.asOf}, ${report.status}, 'local-seed', 4, 'aisles-core', ${sql.json(report)}, 'seed-local-reports')
		on conflict (client_id, run_id, kind, as_of) do nothing
	`;
}

try {
	await assertMember(clientId);
	await assertMember(blockedClientId);
	const source = program(23);
	for (const [index, asOf] of ['2026-01-31T00:00:00.000Z', '2026-02-28T00:00:00.000Z', '2026-03-31T00:00:00.000Z', '2026-04-30T00:00:00.000Z'].entries()) {
		const report = read(asOf, source, index !== 0);
		if (report.status !== 'not_yet_decided') throw new Error(`Expected a running report at ${asOf}, got ${report.status}.`);
		await insert(clientId, 'kibble-run-1', 'running', report);
	}
	const finalReport = read('2026-06-01T00:00:00.000Z', source);
	if (finalReport.status !== 'read') throw new Error(`Expected the final read, got ${finalReport.status}.`);
	await insert(clientId, 'kibble-run-1', 'read', finalReport);
	const blocked = read('2026-04-30T00:00:00.000Z', program(23, 90, 14));
	if (blocked.status !== 'blocked_srm') throw new Error(`Expected a blocked split report, got ${blocked.status}.`);
	await insert(blockedClientId, 'kibble-run-1', 'running', blocked);
	console.log(`Seeded four generated running reports and one generated read for ${clientId}, plus one generated blocked split report for ${blockedClientId}. The first running report intentionally has no delivery, cost, or trust sections.`);
} finally {
	await sql.end();
}
