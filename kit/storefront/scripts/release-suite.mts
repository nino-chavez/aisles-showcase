import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import {
	compareRenderTimings,
	runKitOffEquivalenceCheck,
	runKitVisitorCheck,
	runKillSwitchCheck,
	runLeakCheck,
	runModelDegradedCheck,
	runRenderTimingCheck,
	runSmokeCheck,
	type CheckResult,
	type SyntheticMark,
	type TimingRoute
} from '../src/lib/release/checks.ts';
import { getReleaseSuite, parseReleaseSuiteArguments } from '../src/lib/release/suite.ts';
import { AISLES_RUNTIME_LIMITS } from '../src/lib/server/runtime-limits.ts';

const execFileAsync = promisify(execFile);
const ACTOR = 'release-suite';
const POINTER_PROPAGATION_MS = 65_000;

type ProgramState = 'on' | 'off';

type Report = {
	startedAt: string;
	finishedAt?: string;
	baseUrl: string | null;
	syntheticMark: boolean;
	passed: boolean;
	program: {
		initial: ProgramState | null;
		requested: ProgramState[];
		restored: boolean;
		failure?: string;
	};
	checks: CheckResult[];
	interpretations: string[];
	failures: string[];
};

function argument(name: string): string | null {
	const index = process.argv.indexOf(name);
	return index < 0 ? null : (process.argv[index + 1] ?? null);
}

function repeatedArgument(name: string): string[] {
	const values: string[] = [];
	for (let index = 0; index < process.argv.length; index += 1) {
		if (process.argv[index] === name && process.argv[index + 1] !== undefined) values.push(process.argv[index + 1]);
	}
	return values;
}

function degradedTargets(): { label: string; baseUrl: string }[] {
	return repeatedArgument('--degraded').map((value) => {
		const separator = value.indexOf('=');
		const label = value.slice(0, separator);
		const url = value.slice(separator + 1);
		if (separator < 1 || url === '') throw new Error(`Invalid --degraded value: ${value}. Expected <label>=<url>.`);
		try {
			return { label, baseUrl: new URL(url).toString() };
		} catch {
			throw new Error(`Invalid --degraded URL for ${label}: ${url}`);
		}
	});
}

async function operator(command: string, args: string[]): Promise<unknown> {
	const configured = process.env.OPERATOR_CMD;
	if (!configured) throw new Error('OPERATOR_CMD is required.');
	const { stdout } = await execFileAsync('/bin/sh', ['-c', `${configured} "$@"`, 'release-suite', command, ...args], {
		maxBuffer: 10 * 1024 * 1024
	});
	return JSON.parse(stdout);
}

function pointerState(value: unknown): ProgramState {
	if (
		typeof value === 'object' &&
		value !== null &&
		'program' in value &&
		((value as { program: unknown }).program === 'on' || (value as { program: unknown }).program === 'off')
	) {
		return (value as { program: ProgramState }).program;
	}
	throw new Error('The operator pointer response did not contain program on|off.');
}

async function setProgram(state: ProgramState, report: Report, clientId: string): Promise<void> {
	const result = await operator('program', [clientId, state, ACTOR]);
	if (typeof result !== 'object' || result === null || !('ok' in result) || (result as { ok: unknown }).ok !== true) {
		throw new Error(`The operator refused program ${state}: ${JSON.stringify(result)}`);
	}
	report.program.requested.push(state);
}

async function capture(report: Report, run: () => Promise<CheckResult>): Promise<void> {
	try {
		report.checks.push(await run());
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		report.checks.push({ name: 'unexpected-error', passed: false, failures: [message], details: {} });
	}
}

async function main(): Promise<Report> {
	const { brand } = parseReleaseSuiteArguments(process.argv.slice(2));
	const suite = getReleaseSuite(brand);
	const base = argument('--base');
	const syntheticMark: SyntheticMark | undefined = process.env.SYNTHETIC_KEY_ID && process.env.SYNTHETIC_SECRET
		? { clientId: suite.clientId, keyId: process.env.SYNTHETIC_KEY_ID, secret: process.env.SYNTHETIC_SECRET }
		: undefined;
	if (!syntheticMark) console.warn('SYNTHETIC_KEY_ID and SYNTHETIC_SECRET are not both set; release-suite traffic will be measured as shoppers.');
	const report: Report = {
		startedAt: new Date().toISOString(),
		baseUrl: null,
		syntheticMark: syntheticMark !== undefined,
		passed: false,
		program: { initial: null, requested: [], restored: false },
		checks: [],
		interpretations: [
			`The smoke and timing routes are defined for ${suite.brand}; equivalence uses the brand's kit-off golden routes.`,
			'The successful timing routes each receive 120 sequential requests.'
		],
		failures: []
	};

	if (base === null) {
		report.failures.push('Usage: node scripts/release-suite.mts --base <url> [--brand kibble|kettlewick|openhour] [--degraded <label>=<url>]...');
		return report;
	}
	let degraded: { label: string; baseUrl: string }[];
	try {
		degraded = degradedTargets();
	} catch (error) {
		report.failures.push(error instanceof Error ? error.message : String(error));
		return report;
	}
	try {
		report.baseUrl = new URL(base).toString();
	} catch {
		report.failures.push(`Invalid --base URL: ${base}`);
		return report;
	}

	try {
		report.program.initial = pointerState(await operator('pointer', [suite.clientId]));
		await setProgram('off', report, suite.clientId);
		await capture(report, () => runSmokeCheck({ baseUrl: report.baseUrl!, syntheticMark, suite }));
		await capture(report, () => runKitOffEquivalenceCheck({ baseUrl: report.baseUrl!, syntheticMark, suite }));
		const offTiming = await runRenderTimingCheck({ baseUrl: report.baseUrl!, label: 'kit-off', syntheticMark, suite });
		report.checks.push(offTiming);

		await setProgram('on', report, suite.clientId);
		// Adapters read the pointer every 55 s with a 5 s deadline (T_ptr + T_refresh), so a server can keep serving
		// 'off' for up to 60 s. A first view that lands in that window is never classified (03, step 6), so wait it out.
		await new Promise((resolve) => setTimeout(resolve, POINTER_PROPAGATION_MS));
		report.interpretations.push(`Visitor discovery starts ${POINTER_PROPAGATION_MS / 1000} s after program on, past T_ptr + T_refresh (60 s).`);
		for (const target of degraded) {
			await capture(report, () =>
				runModelDegradedCheck({
					baseUrl: target.baseUrl,
					label: target.label,
					kitOffTimingRoutes: offTiming.details.routes,
					classifyTimeoutMs: AISLES_RUNTIME_LIMITS.classifyTimeoutMs,
					syntheticMark,
					suite
				})
			);
		}
		const discovery = await runKitVisitorCheck({ baseUrl: report.baseUrl!, syntheticMark, suite });
		report.checks.push(discovery.result);
		if (discovery.kitVisitor !== null) {
			report.checks.push(
				await runLeakCheck({
					baseUrl: report.baseUrl!,
					visitors: discovery.visitors,
					kitVisitor: discovery.kitVisitor,
					syntheticMark,
					suite
				})
			);
			const onTiming = await runRenderTimingCheck({
				baseUrl: report.baseUrl!,
				label: 'kit-on',
				jar: discovery.kitVisitor.jar,
				syntheticMark,
				suite
			});
			report.checks.push(onTiming);
			report.checks.push(
				compareRenderTimings(
					offTiming.details.routes as TimingRoute[],
					onTiming.details.routes as TimingRoute[]
				)
			);
			report.checks.push(
				await runKillSwitchCheck({
					baseUrl: report.baseUrl!,
					visitor: discovery.kitVisitor,
					turnOff: () => setProgram('off', report, suite.clientId),
					syntheticMark,
					suite
				})
			);
		} else {
			await setProgram('off', report, suite.clientId);
			report.failures.push('Kit-on leak, timing, and kill-switch checks could not run without a kit visitor.');
		}
	} catch (error) {
		report.failures.push(error instanceof Error ? error.message : String(error));
	} finally {
		if (report.program.initial !== null) {
			try {
				await setProgram(report.program.initial, report, suite.clientId);
				report.program.restored = true;
			} catch (error) {
				report.program.failure = error instanceof Error ? error.message : String(error);
				report.failures.push(`Program restoration failed: ${report.program.failure}`);
			}
		}
	}

	report.finishedAt = new Date().toISOString();
	report.failures.push(...report.checks.flatMap((check) => check.failures));
	report.passed = report.failures.length === 0 && report.program.restored && report.checks.every((check) => check.passed);
	return report;
}

const report = await main();
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
if (!report.passed) process.exitCode = 1;
