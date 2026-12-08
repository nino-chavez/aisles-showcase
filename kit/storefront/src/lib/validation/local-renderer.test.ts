import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hashLayoutTable } from 'aisles-core';
import { compileSourceKey } from 'aisles-core/compile-jobs';
import { savedSourceFixture } from './fixtures/saved-source.js';

import type { RenderedFile, RendererInput } from '../../../renderer/coordinator.js';
import { DockerRendererProcess, spawnDocker, type DockerCommandResult, type DockerCommandRunner, type DockerSpawn } from '../../../renderer/local-process.js';

const job = '11111111-1111-4111-8111-111111111111';
const claim = '22222222-2222-4222-8222-222222222222';
const compileJob = '33333333-3333-4333-8333-333333333333';
const attempt = '44444444-4444-4444-8444-444444444444';
const encoder = new TextEncoder();
const directories: string[] = [];
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const json = (value: unknown) => encoder.encode(JSON.stringify(value));
const copy = <T>(value: T): T => structuredClone(value);
const base = join(process.cwd(), 'src/lib/validation/fixtures/rendered-coordinator');

afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))); });

function validArtifacts(): { draft: Uint8Array; snapshot: Uint8Array; input: RendererInput; files: RenderedFile[] } {
	const saved = savedSourceFixture();
	const { sourceDigest, table: draft, snapshot } = saved;
	const draftBytes = saved.draft;
	const evidence = copy(JSON.parse(Buffer.from(requireFixture(join(base, 'evidence.json'))).toString('utf8')));
	const report = copy(JSON.parse(Buffer.from(requireFixture(join(base, 'rendered.json'))).toString('utf8')));
	const index = copy(JSON.parse(Buffer.from(requireFixture(join(base, 'previews/index.json'))).toString('utf8')));
	report.contentHash = draft.contentHash;
	report.layouts = report.layouts.map((layout: Record<string, unknown>) => ({ pageType: layout.pageType, state: layout.state, arm: layout.arm, zones: layout.zones, fallbacks: layout.fallbacks, axeViolations: layout.axeViolations }));
	index.contentHash = draft.contentHash;
	evidence.source = { ...evidence.source, contentHash: draft.contentHash, sha256: sha(draftBytes) };
	evidence.report.sha256 = sha(json(report)); evidence.index.sha256 = sha(json(index));
	const files: RenderedFile[] = [{ path: 'rendered.json', bytes: json(report) }, { path: 'previews/index.json', bytes: json(index) }];
	for (const page of evidence.previewPages) files.push({ path: page.path, bytes: requireFixture(join(base, page.path)) });
	evidence.previewPages = files.filter((file) => file.path.startsWith('previews/pages/')).map((file) => ({ path: file.path, sha256: sha(file.bytes) }));
	files.push({ path: 'evidence.json', bytes: json(evidence) });
	return { draft: draftBytes, snapshot, input: { job_id: job, claim_id: claim, compile_job_id: compileJob, client_id: 'kibble-and-co', table_version: 'kibble-draft-6', source_digest: sourceDigest, content_hash: draft.contentHash, artifact_key: 'clients/kibble-and-co/drafts/kibble-draft-6.json', renderer_version: 'linux', capability_reference: 'base', claimed_at: '2026-10-05T12:00:00Z', status: 'held' }, files };
}

function requireFixture(path: string): Uint8Array { return new Uint8Array(readFileSync(path)); }

type Fake = {
	calls: string[][]; runner: DockerCommandRunner; setFiles(files: readonly RenderedFile[]): void;
	setStart(value: 'success' | 'failure' | 'wait'): void; setInspection(value: 'certain' | 'uncertain'): void;
	setCreate(value: 'success' | 'wait' | 'timeout' | 'failed-present'): void; finishCreate(): void; setExisting(value: boolean): void;
	setAfterWrite(value: ((output: string) => Promise<void>) | undefined): void;
};
function fakeDocker(): Fake {
	const calls: string[][] = []; let output = ''; let present = false; let running = false; let start: 'success' | 'failure' | 'wait' = 'success'; let create: 'success' | 'wait' | 'timeout' | 'failed-present' = 'success'; let finishCreate: (() => void) | undefined; let inspection: 'certain' | 'uncertain' = 'certain'; let files: readonly RenderedFile[] = []; let afterWrite: ((output: string) => Promise<void>) | undefined;
	const ok = (): DockerCommandResult => ({ code: 0, signal: null, timedOut: false, stdout: '', stderr: '' });
	const write = async () => {
		const result = join(output, 'result');
		await mkdir(result, { recursive: true });
		for (const file of files) { const destination = join(result, file.path); await mkdir(dirname(destination), { recursive: true }); await writeFile(destination, file.bytes); }
		await afterWrite?.(output);
	};
	const runner: DockerCommandRunner = async (args, options) => {
		calls.push([...args]);
		if (args[0] === 'create') { output = args.find((value) => value.includes('dst=/proof'))!.match(/src=([^,]+)/)![1]!; if (create === 'wait') await new Promise<void>((resolve) => { finishCreate = resolve; }); if (create === 'timeout') return { ...ok(), code: null, signal: 'SIGTERM', timedOut: true }; present = true; running = false; return create === 'failed-present' ? { ...ok(), code: 1 } : ok(); }
		if (args[0] === 'start') {
			running = true;
			if (start === 'wait') return await new Promise<DockerCommandResult>((_resolve, reject) => options.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
			if (start === 'failure') return { ...ok(), code: 1, stderr: 'render failed' };
			await write(); running = false; return ok();
		}
		if (args[0] === 'ps') return inspection === 'uncertain' && present ? { ...ok(), code: 1, stderr: 'daemon unavailable' } : { ...ok(), stdout: present ? `${args.at(-1)!.slice('name=^/'.length, -1)}\n` : '' };
		if (args[0] === 'inspect') return { ...ok(), stdout: running ? 'true\n' : 'false\n' };
		if (args[0] === 'stop' || args[0] === 'kill') { running = false; return ok(); }
		if (args[0] === 'rm') { present = false; return ok(); }
		throw new Error(`unexpected docker command ${args[0]}`);
	};
	return {
		calls, runner, setFiles: (value) => { files = value; }, setStart: (value) => { start = value; }, setInspection: (value) => { inspection = value; },
		setCreate: (value) => { create = value; }, finishCreate: () => { finishCreate?.(); }, setExisting: (value) => { present = value; }, setAfterWrite: (value) => { afterWrite = value; },
	};
}

async function setup() {
	const scratch = await mkdtemp(join(tmpdir(), 'aisles-local-renderer-'));
	directories.push(scratch);
	const artifacts = validArtifacts(); const docker = fakeDocker(); docker.setFiles(artifacts.files);
	const store = { get: async (key: string) => key === artifacts.input.artifact_key ? artifacts.draft : key === compileSourceKey(artifacts.input.client_id, artifacts.input.source_digest) ? artifacts.snapshot : null };
	const process = new DockerRendererProcess('sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', scratch, store, docker.runner);
	return { artifacts, docker, process };
}

describe('DockerRendererProcess', () => {
	it('collects exact evidence using bundle-relative index paths without a second previews prefix', async () => {
		const f = await setup();
		const index = JSON.parse(new TextDecoder().decode(f.artifacts.files.find(file => file.path === 'previews/index.json')!.bytes));
		index.pages = index.pages.map((page: { path: string }) => ({ ...page, path: `previews/${page.path}` }));
		const indexBytes = json(index);
		const evidence = JSON.parse(new TextDecoder().decode(f.artifacts.files.find(file => file.path === 'evidence.json')!.bytes));
		evidence.schemaVersion = 2;
		evidence.index.sha256 = sha(indexBytes);
		const files = f.artifacts.files.map(file => file.path === 'previews/index.json' ? { ...file, bytes: indexBytes } : file.path === 'evidence.json' ? { ...file, bytes: json(evidence) } : file);
		f.docker.setFiles(files);
		const collected = await f.process.render(f.artifacts.input, attempt, new AbortController().signal);
		expect(collected.map(file => file.path).sort()).toEqual(files.map(file => file.path).sort());
		expect(collected.map(file => sha(file.bytes)).sort()).toEqual(files.map(file => sha(file.bytes)).sort());
		expect(await f.process.confirmedStopped()).toBe(true);
	});

	it('refuses a source identity mismatch before Docker create', async () => {
		const f = await setup();
		const invalid = new DockerRendererProcess('sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', directories.at(-1)!, { get: async () => json({}) }, f.docker.runner);
		await expect(invalid.render(f.artifacts.input, attempt, new AbortController().signal)).rejects.toThrow('renderer_source');
		expect(f.docker.calls).toEqual([]);
	});

	it('uses the proven offline nonroot argument set and returns only expected artifacts', async () => {
		const f = await setup();
		await expect(f.process.render(f.artifacts.input, attempt, new AbortController().signal)).resolves.toHaveLength(f.artifacts.files.length);
		const create = f.docker.calls.find((call) => call[0] === 'create')!;
		expect(create).toEqual(expect.arrayContaining(['--platform', 'linux/amd64', '--network', 'none', '--read-only', '--user', '1000:1000', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory', '2g', '--pids-limit', '256', 'VALIDATE_CLIENT_ID=kibble-and-co']));
		expect(create.join(' ')).toContain('readonly');
		expect(await f.process.confirmedStopped()).toBe(true);
	});

	it('reports renderer exit failure after cleaning its named container', async () => {
		const f = await setup(); f.docker.setStart('failure');
		await expect(f.process.render(f.artifacts.input, attempt, new AbortController().signal)).rejects.toThrow('docker_start_failed');
		expect(f.docker.calls.some((call) => call[0] === 'rm')).toBe(true);
		expect(await f.process.confirmedStopped()).toBe(true);
	});

	it('aborts by stopping and removing only its named container before it resolves', async () => {
		const f = await setup(); f.docker.setStart('wait'); const controller = new AbortController();
		const rendering = f.process.render(f.artifacts.input, attempt, controller.signal);
		while (!f.docker.calls.some((call) => call[0] === 'start')) await new Promise((resolve) => setTimeout(resolve, 0));
		controller.abort();
		await expect(rendering).rejects.toThrow(/aborted|renderer_aborted/);
		expect(f.docker.calls.some((call) => call[0] === 'stop')).toBe(true);
		expect(f.docker.calls.some((call) => call[0] === 'rm')).toBe(true);
		expect(await f.process.confirmedStopped()).toBe(true);
	});

	it('keeps retry closed when Docker inspection cannot prove cleanup', async () => {
		const f = await setup(); f.docker.setStart('failure'); f.docker.setInspection('uncertain');
		await expect(f.process.render(f.artifacts.input, attempt, new AbortController().signal)).rejects.toThrow('renderer_cleanup_unconfirmed');
		expect(await f.process.confirmedStopped()).toBe(false);
		await expect(f.process.render(f.artifacts.input, '55555555-5555-4555-8555-555555555555', new AbortController().signal)).rejects.toThrow('renderer_process_unconfirmed');
		expect(f.docker.calls.filter((call) => call[0] === 'create')).toHaveLength(1);
	});

	it('leaves a pre-existing attempt and its sentinel untouched', async () => {
		const f = await setup();
		const attemptRoot = join(directories.at(-1)!, `render-${job}-${attempt}`);
		await mkdir(attemptRoot); await writeFile(join(attemptRoot, 'sentinel.txt'), 'keep');
		await expect(f.process.render(f.artifacts.input, attempt, new AbortController().signal)).rejects.toMatchObject({ code: 'EEXIST' });
		expect(readFileSync(join(attemptRoot, 'sentinel.txt'), 'utf8')).toBe('keep');
		expect(f.docker.calls).toEqual([]);
	});

	it('waits for a delayed create, then removes only the confirmed owned container after abort', async () => {
		const f = await setup(); f.docker.setCreate('wait'); const controller = new AbortController();
		const rendering = f.process.render(f.artifacts.input, attempt, controller.signal);
		while (!f.docker.calls.some((call) => call[0] === 'create')) await new Promise((resolve) => setTimeout(resolve, 0));
		controller.abort();
		expect(f.docker.calls.some((call) => call[0] === 'rm')).toBe(false);
		f.docker.finishCreate();
		await expect(rendering).rejects.toThrow('renderer_aborted');
		expect(f.docker.calls.some((call) => call[0] === 'start')).toBe(false);
		expect(f.docker.calls.filter((call) => call[0] === 'rm')).toHaveLength(1);
		expect(await f.process.confirmedStopped()).toBe(true);
	});

	it('refuses a pre-existing name without stopping or removing it', async () => {
		const f = await setup(); f.docker.setExisting(true);
		await expect(f.process.render(f.artifacts.input, attempt, new AbortController().signal)).rejects.toThrow('renderer_container_name_collision');
		expect(f.docker.calls.map((call) => call[0])).toEqual(['ps']);
	});

	it('keeps a timed-out create unconfirmed for operator reconciliation', async () => {
		const f = await setup(); f.docker.setCreate('timeout');
		await expect(f.process.render(f.artifacts.input, attempt, new AbortController().signal)).rejects.toThrow('renderer_cleanup_unconfirmed');
		expect(await f.process.confirmedStopped()).toBe(false);
		expect(f.docker.calls.map((call) => call[0])).toEqual(['ps', 'create']);
	});

	it('does not treat a nonzero create reply with a present name as confirmed cleanup', async () => {
		const f = await setup(); f.docker.setCreate('failed-present');
		await expect(f.process.render(f.artifacts.input, attempt, new AbortController().signal)).rejects.toThrow('renderer_cleanup_unconfirmed');
		expect(await f.process.confirmedStopped()).toBe(false);
		expect(f.docker.calls.some(call => ['stop', 'kill', 'rm', 'start'].includes(call[0]!))).toBe(false);
	});

	it('makes the direct source mount readable but not writable to the nonroot container', async () => {
		const f = await setup();
		await f.process.render(f.artifacts.input, attempt, new AbortController().signal);
		const create = f.docker.calls.find((call) => call[0] === 'create')!;
		const source = create.find((value) => value.includes('dst=/input/table.json'))!.match(/src=([^,]+)/)![1]!;
		expect((await stat(source)).mode & 0o777).toBe(0o444);
	});

	it('refuses a bind mount path with a Docker mount delimiter before create', async () => {
		const f = await setup(); const scratch = await mkdtemp(join(tmpdir(), 'aisles,local-renderer-')); directories.push(scratch);
		const process = new DockerRendererProcess('sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', scratch, { get: async (key) => key === f.artifacts.input.artifact_key ? f.artifacts.draft : f.artifacts.snapshot }, f.docker.runner);
		await expect(process.render(f.artifacts.input, attempt, new AbortController().signal)).rejects.toThrow('unsafe_renderer_mount_path');
		expect(f.docker.calls).toEqual([]);
	});

	it('rejects evidence traversal and oversized artifacts after a zero exit', async () => {
		const f = await setup(); const traversal = f.artifacts.files.map((file) => file.path === 'evidence.json' ? { ...file, bytes: json({ ...JSON.parse(new TextDecoder().decode(file.bytes)), previewPages: [{ path: '../outside.html', sha256: 'a'.repeat(64) }] }) } : file);
		f.docker.setFiles(traversal);
		await expect(f.process.render(f.artifacts.input, attempt, new AbortController().signal)).rejects.toThrow('unsafe_renderer_artifact_path');
		const g = await setup(); const huge = g.artifacts.files.map((file) => file.path === 'rendered.json' ? { ...file, bytes: new Uint8Array(2_000_001).fill(1) } : file);
		g.docker.setFiles(huge);
		await expect(g.process.render(g.artifacts.input, '55555555-5555-4555-8555-555555555555', new AbortController().signal)).rejects.toThrow('unsafe_renderer_artifact');
	});

	it('does not follow a parent-directory symlink outside the output mount', async () => {
		const f = await setup();
		f.docker.setAfterWrite(async (output) => {
			const result = join(output, 'result'), previews = join(result, 'previews'), outside = join(dirname(output), 'external-sentinel');
			await mkdir(outside); await writeFile(join(outside, 'index.json'), 'outside sentinel must not be parsed');
			await rm(previews, { recursive: true }); await symlink(outside, previews);
		});
		await expect(f.process.render(f.artifacts.input, attempt, new AbortController().signal)).rejects.toThrow('unsafe_renderer_artifact');
	});

	it('bounds empty output-tree traversal before accepting the receipt', async () => {
		const f = await setup();
		f.docker.setAfterWrite(async (output) => {
			let directory = join(output, 'result');
			for (let depth = 0; depth <= 16; depth += 1) { directory = join(directory, `empty-${depth}`); await mkdir(directory); }
		});
		await expect(f.process.render(f.artifacts.input, attempt, new AbortController().signal)).rejects.toThrow('renderer_output_limit');
	});
});

describe('spawnDocker', () => {
	it('ends the wait honestly when a CLI never acknowledges SIGKILL', async () => {
		vi.useFakeTimers();
		try {
			const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough(),kill:vi.fn(()=>true)});
			const result=spawnDocker(['create'],{timeoutMs:1},(()=>child) as unknown as DockerSpawn);
			const assertion=expect(result).rejects.toThrow('docker_cli_exit_unconfirmed');
			await vi.advanceTimersByTimeAsync(4_001); await assertion;
			expect(child.kill.mock.calls).toEqual([['SIGTERM'],['SIGKILL']]);
		} finally { vi.useRealTimers(); }
	});

	it('does not spawn after abort, bounds output, and escalates a stalled CLI once', async () => {
		const preAborted = new AbortController(); preAborted.abort(); let launches = 0;
		await expect(spawnDocker(['version'], { timeoutMs: 1, signal: preAborted.signal }, (() => { launches += 1; throw new Error('must not launch'); }) as DockerSpawn)).rejects.toThrow('renderer_aborted');
		expect(launches).toBe(0);

		const signals: string[] = []; const child = Object.assign(new EventEmitter(), {
			stdout: new PassThrough(), stderr: new PassThrough(),
			kill(signal: string) { signals.push(signal); if (signal === 'SIGKILL') setImmediate(() => child.emit('close', null, 'SIGKILL')); return true; },
		});
		const result = await spawnDocker(['version'], { timeoutMs: 1 }, (() => {
			child.stdout.write(Buffer.alloc(300 * 1024, 0x61)); return child;
		}) as unknown as DockerSpawn);
		expect(signals).toEqual(['SIGTERM', 'SIGKILL']);
		expect(result.timedOut).toBe(true);
		expect(Buffer.byteLength(result.stdout)).toBe(256 * 1024);
	});
});
