import { compileSourceKey, verifyCompileSource, COMPILE_SOURCE_MAX_BYTES } from 'aisles-core/compile-jobs';
import { spawn, type ChildProcess } from 'node:child_process';
import { chmod, lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import { RENDERED_EVIDENCE_LIMITS } from 'aisles-core';
import { validateReviewTable } from 'aisles-core/draft-review';
import { parseRenderedValidationInput } from 'aisles-core/rendered-validation-input';

import type { ImmutableObjectStore, RenderAttempt, RenderedFile, RendererInput, RendererProcess } from './coordinator.js';

const imageId = /^sha256:[0-9a-f]{64}$/;
const attemptIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const dockerName = /^[a-z0-9][a-z0-9_.-]{0,127}$/;
const maxLogBytes = 256 * 1024;
const commandTimeoutMs = 30_000;
const startTimeoutMs = 280_000;
const commandKillGraceMs = 2_000;
const maxOutputEntries = RENDERED_EVIDENCE_LIMITS.pages * 4 + 32;
const maxOutputDepth = 16;

export type DockerCommandResult = { code: number | null; signal: string | null; timedOut: boolean; stdout: string; stderr: string; aborted?: boolean };
export type DockerCommandOptions = { timeoutMs: number; signal?: AbortSignal };
export type DockerCommandRunner = (args: readonly string[], options: DockerCommandOptions) => Promise<DockerCommandResult>;
export type DockerSpawn = typeof spawn;

type CreateState = 'pending' | 'owned' | 'not_created' | 'ambiguous';
type ActiveContainer = { name: string; stopped: boolean; cleanupAttempted: boolean; createState: CreateState; creation: Promise<DockerCommandResult> };

function bounded(value: string): string { return Buffer.from(value).subarray(0, maxLogBytes).toString('utf8'); }
function safeRelative(path: string): boolean {
	return path.length > 0 && path.length <= 1024 && !path.includes('\\') && !/[\u0000-\u001f\u007f]/.test(path)
		&& path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}
function childPath(root: string, path: string): string {
	if (!safeRelative(path)) throw new Error('unsafe_renderer_artifact_path');
	const candidate = resolve(root, path);
	if (!candidate.startsWith(`${root}${sep}`)) throw new Error('unsafe_renderer_artifact_path');
	return candidate;
}
function mountPathSafe(path: string): boolean {
	return isAbsolute(path) && path.split(sep).every((part) => !part.includes(',') && !/[\u0000-\u001f\u007f]/.test(part));
}
function outputPaths(evidence: unknown): string[] {
	if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) throw new Error('invalid_renderer_evidence');
	const record = evidence as Record<string, unknown>;
	if (record.schemaVersion !== 1 && record.schemaVersion !== 2) throw new Error('invalid_renderer_evidence');
	const path = (value: unknown): string => {
		if (!value || typeof value !== 'object' || Array.isArray(value) || typeof (value as Record<string, unknown>).path !== 'string') throw new Error('invalid_renderer_evidence');
		return (value as Record<string, unknown>).path as string;
	};
	if (path(record.report) !== 'rendered.json' || path(record.index) !== 'previews/index.json' || !Array.isArray(record.previewPages)) {
		throw new Error('invalid_renderer_evidence');
	}
	if (record.previewPages.length < 1 || record.previewPages.length > RENDERED_EVIDENCE_LIMITS.pages) throw new Error('renderer_output_limit');
	const paths = ['evidence.json', path(record.report), path(record.index), ...record.previewPages.map(path)];
	if (paths.some((item) => !safeRelative(item)) || new Set(paths).size !== paths.length) throw new Error('unsafe_renderer_artifact_path');
	return paths;
}

/**
 * Local test/release-candidate bridge only. It owns a single Docker container at
 * a time and makes no claim about R2, Durable Objects, or cross-process locks.
 */
export class DockerRendererProcess implements RendererProcess {
	private active: ActiveContainer | undefined;
	private cleanup: Promise<boolean> | undefined;
	private scratch: string | undefined;

	constructor(
		private readonly immutableImageId: string,
		private readonly scratchDirectory: string,
		private readonly objects: Pick<ImmutableObjectStore, 'get'>,
		private readonly docker: DockerCommandRunner = spawnDocker,
	) {
		if (!imageId.test(immutableImageId) || !isAbsolute(scratchDirectory)) {
			throw new Error('invalid_local_renderer_configuration');
		}
	}

	describeAttempt(input: RendererInput, attemptId: string): RenderAttempt {
		if (!attemptIdPattern.test(attemptId)) throw new Error('invalid_renderer_attempt');
		return { attemptId, owner: `docker:${input.job_id}:${input.claim_id}:${attemptId}`, image: this.immutableImageId, rendererVersion: input.renderer_version, capabilityReference: input.capability_reference };
	}

	async render(input: RendererInput, attemptId: string, signal: AbortSignal): Promise<readonly RenderedFile[]> {
		if (this.active && !this.active.stopped) throw new Error('renderer_process_unconfirmed');
		if (!attemptIdPattern.test(attemptId) || parseRenderedValidationInput(input, { jobId: input.job_id, claimId: input.claim_id }) === null) {
			throw new Error('invalid_renderer_input');
		}
		const root = await this.verifiedScratch();
		const source = await this.readAndVerifySource(input);
		if (signal.aborted) throw new Error('renderer_aborted');
		const name = `aisles-storefront-renderer-${input.job_id}-${attemptId}`;
		if (!dockerName.test(name)) throw new Error('invalid_renderer_identity');
		const attempt = await this.createAttempt(root, input, attemptId, source);
		if (!mountPathSafe(attempt.source) || !mountPathSafe(attempt.output)) throw new Error('unsafe_renderer_mount_path');
		const alreadyPresent = await this.present(name);
		if (alreadyPresent === undefined) throw new Error('renderer_container_name_unconfirmed');
		if (alreadyPresent) throw new Error('renderer_container_name_collision');
		if (signal.aborted) throw new Error('renderer_aborted');
		let resolveCreation!: (result: DockerCommandResult) => void;
		let rejectCreation!: (reason: unknown) => void;
		const creation = new Promise<DockerCommandResult>((resolveCreationPromise, rejectCreationPromise) => { resolveCreation = resolveCreationPromise; rejectCreation = rejectCreationPromise; });
		this.active = { name, stopped: false, cleanupAttempted: false, createState: 'pending', creation };
		let aborted = false;
		const abort = () => { aborted = true; void this.stopAndRemove(); };
		signal.addEventListener('abort', abort, { once: true });
		try {
			void this.docker(this.createArgs(name, attempt, input), { timeoutMs: commandTimeoutMs, signal }).then(
				(result) => {
					if (this.active) this.active.createState = result.timedOut || result.aborted ? 'ambiguous' : result.code === 0 ? 'owned' : 'not_created';
					resolveCreation(result);
				},
				(error) => { if (this.active) this.active.createState = 'ambiguous'; rejectCreation(error); },
			);
			const created = await creation;
			await this.writeLog(attempt, 'create', created);
			if (created.code !== 0 || created.timedOut || created.aborted) throw new Error('docker_create_failed');
			if (aborted || signal.aborted) throw new Error('renderer_aborted');
			const started = await this.docker(['start', '--attach', name], { timeoutMs: startTimeoutMs, signal });
			await this.writeLog(attempt, 'start', started);
			if (aborted || signal.aborted) throw new Error('renderer_aborted');
			if (started.code !== 0 || started.timedOut) throw new Error('docker_start_failed');
			if (!await this.stopAndRemove()) throw new Error('renderer_cleanup_unconfirmed');
			return await this.collectOutput(attempt.output);
		} catch (error) {
			if (!await this.stopAndRemove()) throw new Error('renderer_cleanup_unconfirmed');
			throw error;
		} finally {
			signal.removeEventListener('abort', abort);
		}
	}

	async confirmedStopped(recorded?: RenderAttempt): Promise<boolean> {
		if (recorded) {
			const parts = recorded.owner.split(':');
			if (parts.length !== 4 || parts[0] !== 'docker' || !attemptIdPattern.test(parts[1]!) || !attemptIdPattern.test(parts[2]!) || parts[3] !== recorded.attemptId || recorded.image !== this.immutableImageId) return false;
			const name = `aisles-storefront-renderer-${parts[1]}-${recorded.attemptId}`;
			if (!this.active) {
				// Historical Docker containers do not carry durable ownership labels.
				// Authoritative absence is safe; a present process stays fenced.
				return await this.present(name) === false;
			}
			if (this.active.name !== name) return false;
		}
		if (!this.active) return true;
		if (!this.active.stopped) await this.stopAndRemove();
		return this.active.stopped;
	}

	private async verifiedScratch(): Promise<string> {
		if (this.scratch) return this.scratch;
		const actual = await realpath(this.scratchDirectory);
		if (actual === sep) throw new Error('unsafe_renderer_scratch');
		const info = await lstat(actual);
		if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('unsafe_renderer_scratch');
		this.scratch = actual;
		return actual;
	}

	private async readAndVerifySource(input: RendererInput): Promise<{ table: Uint8Array; snapshot: Uint8Array }> {
		const bytes = await this.objects.get(input.artifact_key);
		if (!bytes || bytes.byteLength === 0 || bytes.byteLength > RENDERED_EVIDENCE_LIMITS.artifactBytes) throw new Error('renderer_source_limit');
		let raw: unknown;
		try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw new Error('renderer_source_invalid'); }
		const table = await validateReviewTable(raw, { clientId: input.client_id, tableVersion: input.table_version });
		if (!table || table.contentHash !== input.content_hash || table.builtFrom.approvedCopySet !== input.source_digest) {
			throw new Error('renderer_source_identity_refused');
		}
		const snapshot = await this.objects.get(compileSourceKey(input.client_id, input.source_digest));
		if (!snapshot || snapshot.byteLength > COMPILE_SOURCE_MAX_BYTES || !await verifyCompileSource(snapshot, table)) throw new Error('renderer_compile_source_refused');
		return { table: bytes, snapshot };
	}

	private async createAttempt(root: string, input: RendererInput, attemptId: string, source: { table: Uint8Array; snapshot: Uint8Array }): Promise<{ root: string; source: string; snapshot: string; output: string }> {
		const attemptRoot = join(root, `render-${input.job_id}-${attemptId}`);
		const sourceDirectory = join(attemptRoot, 'source');
		const output = join(attemptRoot, 'output');
		await mkdir(attemptRoot, { mode: 0o700 });
		await mkdir(sourceDirectory, { mode: 0o700 });
		await mkdir(output, { mode: 0o700 });
		const sourcePath = join(sourceDirectory, 'table.json');
		// These are the exact saved table and source snapshot. A directly bind-mounted
		// file must be readable by Docker's uid 1000, but never writable.
		await writeFile(sourcePath, source.table, { flag: 'wx', mode: 0o444 });
		await chmod(sourcePath, 0o444); // Creation modes are narrowed by a private caller's umask.
		const snapshotPath = join(sourceDirectory, 'source.json');
		await writeFile(snapshotPath, source.snapshot, { flag: 'wx', mode: 0o444 });
		await chmod(snapshotPath, 0o444);
		// The image's nonroot user can write only this attempt's output mount.
		await chmod(output, 0o777);
		return { root: attemptRoot, source: sourcePath, snapshot: snapshotPath, output };
	}

	private createArgs(name: string, attempt: { source: string; snapshot: string; output: string }, input: RendererInput): string[] {
		return [
			'create', '--name', name, '--platform', 'linux/amd64', '--network', 'none', '--read-only', '--user', '1000:1000',
			'--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory', '2g', '--cpus', '2', '--pids-limit', '256',
			'--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=128m,mode=1777',
			'--tmpfs', '/app/.svelte-kit:rw,nosuid,nodev,size=128m,mode=1777',
			'--tmpfs', '/app/node_modules/.vite:rw,nosuid,nodev,size=128m,mode=1777',
			'--tmpfs', '/app/node_modules/.vite-temp:rw,nosuid,nodev,size=32m,mode=1777',
			'--mount', `type=bind,src=${attempt.source},dst=/input/table.json,readonly`,
			'--mount', `type=bind,src=${attempt.snapshot},dst=/input/source.json,readonly`,
			'--mount', `type=bind,src=${attempt.output},dst=/proof`,
			'--env', 'VALIDATE_MODE=saved-source', '--env', 'VALIDATE_SOURCE=/input/source.json', '--env', 'VALIDATE_TABLE=/input/table.json', '--env', 'VALIDATE_OUT=/proof/result',
			'--env', `VALIDATE_CLIENT_ID=${input.client_id}`, '--env', `VALIDATE_COMPILE_JOB_ID=${input.compile_job_id}`, '--env', `VALIDATE_TABLE_VERSION=${input.table_version}`, '--env', `VALIDATE_CONTENT_HASH=${input.content_hash}`,
			this.immutableImageId,
		];
	}

	private async stopAndRemove(): Promise<boolean> {
		if (!this.active) return true;
		if (this.cleanup) return this.cleanup;
		if (this.active.cleanupAttempted) return this.active.stopped;
		this.active.cleanupAttempted = true;
		this.cleanup = this.cleanupOwned(this.active).catch(() => false).finally(() => { this.cleanup = undefined; });
		return this.cleanup;
	}

	private async cleanupOwned(active: ActiveContainer): Promise<boolean> {
		try { await active.creation; } catch { return false; }
		if (active.createState === 'pending' || active.createState === 'ambiguous') return false;
		if (active.createState === 'not_created') {
			// A failed CLI reply does not prove the daemon created nothing. A
			// now-present name has uncertain ownership, so never remove it.
			active.stopped = await this.present(active.name) === false;
			return active.stopped;
		}
		const present = await this.present(active.name);
		if (present === undefined) return false;
		if (present) {
			const running = await this.running(active.name);
			if (running === undefined) return false;
			if (running) {
				const first = await this.docker(['stop', '--time', '5', active.name], { timeoutMs: commandTimeoutMs });
				if (first.code !== 0 || first.timedOut) {
					const killed = await this.docker(['kill', active.name], { timeoutMs: commandTimeoutMs });
					if (killed.code !== 0 || killed.timedOut) return false;
				}
				if (await this.running(active.name) !== false) return false;
			}
			const removed = await this.docker(['rm', active.name], { timeoutMs: commandTimeoutMs });
			if (removed.code !== 0 || removed.timedOut || await this.present(active.name) !== false) return false;
		}
		active.stopped = true;
		return true;
	}

	private async present(name: string): Promise<boolean | undefined> {
		let result: DockerCommandResult;
		try { result = await this.docker(['ps', '--all', '--format', '{{.Names}}', '--filter', `name=^/${name}$`], { timeoutMs: commandTimeoutMs }); } catch { return undefined; }
		if (result.code !== 0 || result.timedOut) return undefined;
		return result.stdout.split(/\r?\n/).some((line) => line.trim() === name);
	}
	private async running(name: string): Promise<boolean | undefined> {
		let result: DockerCommandResult;
		try { result = await this.docker(['inspect', '--format', '{{.State.Running}}', name], { timeoutMs: commandTimeoutMs }); } catch { return undefined; }
		if (result.code !== 0 || result.timedOut) return undefined;
		return result.stdout.trim() === 'true' ? true : result.stdout.trim() === 'false' ? false : undefined;
	}

	private async collectOutput(output: string): Promise<RenderedFile[]> {
		const result = childPath(output, 'result');
		const resultInfo = await lstat(result);
		if (!resultInfo.isDirectory() || resultInfo.isSymbolicLink()) throw new Error('unsafe_renderer_artifact');
		const evidenceBytes = await this.readRegular(result, 'evidence.json');
		let total = evidenceBytes.byteLength;
		let evidence: unknown;
		try { evidence = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(evidenceBytes)); } catch { throw new Error('invalid_renderer_evidence'); }
		const paths = outputPaths(evidence);
		const indexBytes = await this.readRegular(result, 'previews/index.json', RENDERED_EVIDENCE_LIMITS.totalBytes - total);
		total += indexBytes.byteLength;
		let index: unknown;
		try { index = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(indexBytes)); } catch { throw new Error('invalid_renderer_index'); }
		if (!index || typeof index !== 'object' || Array.isArray(index)) throw new Error('invalid_renderer_index');
		const indexPages = (index as Record<string, unknown>).pages;
		if (!Array.isArray(indexPages)) throw new Error('invalid_renderer_index');
		const indexed: string[] = indexPages.map((page: unknown): string => {
			if (!page || typeof page !== 'object' || Array.isArray(page) || typeof (page as Record<string, unknown>).path !== 'string') throw new Error('invalid_renderer_index');
			const path = (page as Record<string, unknown>).path as string;
			// v2 paths are relative to the render bundle; v1 paths were relative to previews/.
			return (evidence as Record<string, unknown>).schemaVersion === 2 ? path : `previews/${path}`;
		});
		const evidenced: string[] = paths.filter((path: string) => path.startsWith('previews/pages/'));
		if (new Set(indexed).size !== indexed.length || indexed.length !== evidenced.length || indexed.some((path) => !evidenced.includes(path))) {
			throw new Error('renderer_output_index_mismatch');
		}
		const files: RenderedFile[] = [];
		total = 0;
		for (const path of paths) {
			const bytes = path === 'evidence.json' ? evidenceBytes : path === 'previews/index.json' ? indexBytes : await this.readRegular(result, path, RENDERED_EVIDENCE_LIMITS.totalBytes - total);
			total += bytes.byteLength;
			if (total > RENDERED_EVIDENCE_LIMITS.totalBytes) throw new Error('renderer_output_limit');
			files.push({ path, bytes });
		}
		if (files.length > RENDERED_EVIDENCE_LIMITS.pages + 3) throw new Error('renderer_output_limit');
		await this.noUnknownArtifacts(result, new Set(paths));
		return files;
	}

	private async readRegular(root: string, path: string, remaining: number = RENDERED_EVIDENCE_LIMITS.totalBytes): Promise<Uint8Array> {
		const location = childPath(root, path);
		const rootRealpath = await this.safeDirectory(root);
		const parts = path.split('/');
		let parent = root;
		for (const part of parts.slice(0, -1)) {
			parent = join(parent, part);
			const actualParent = await this.safeDirectory(parent);
			if (!this.inside(rootRealpath, actualParent)) throw new Error('unsafe_renderer_artifact');
		}
		const actual = await realpath(location);
		if (!this.inside(rootRealpath, actual)) throw new Error('unsafe_renderer_artifact');
		const info = await lstat(location);
		if (!info.isFile() || info.isSymbolicLink() || info.size <= 0 || info.size > RENDERED_EVIDENCE_LIMITS.artifactBytes) {
			throw new Error('unsafe_renderer_artifact');
		}
		if (info.size > remaining) throw new Error('renderer_output_limit');
		return new Uint8Array(await readFile(actual));
	}

	private inside(root: string, target: string): boolean { return target === root || target.startsWith(`${root}${sep}`); }
	private async safeDirectory(location: string): Promise<string> {
		const info = await lstat(location);
		if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('unsafe_renderer_artifact');
		return await realpath(location);
	}

	private async noUnknownArtifacts(root: string, expected: Set<string>): Promise<void> {
		const found = new Set<string>();
		let entries = 0;
		const walk = async (directory: string, depth: number): Promise<void> => {
			if (depth > maxOutputDepth) throw new Error('renderer_output_limit');
			for (const entry of await readdir(directory, { withFileTypes: true })) {
				if (++entries > maxOutputEntries) throw new Error('renderer_output_limit');
				const location = join(directory, entry.name);
				const info = await lstat(location);
				if (info.isSymbolicLink()) throw new Error('unsafe_renderer_artifact');
				if (info.isDirectory()) { await walk(location, depth + 1); continue; }
				if (!info.isFile()) throw new Error('unsafe_renderer_artifact');
				found.add(relative(root, location).split(sep).join('/'));
			}
		};
		await walk(root, 0);
		if (found.size !== expected.size || [...found].some((path) => !expected.has(path))) throw new Error('unknown_renderer_artifact');
	}

	private async writeLog(attempt: { root: string }, phase: string, result: DockerCommandResult): Promise<void> {
		await writeFile(join(attempt.root, `${phase}.log`), `${bounded(result.stdout)}${bounded(result.stderr)}`, { mode: 0o600 });
	}
}

export async function spawnDocker(args: readonly string[], options: DockerCommandOptions, launch: DockerSpawn = spawn): Promise<DockerCommandResult> {
	if (options.signal?.aborted) throw new Error('renderer_aborted');
	return await new Promise((resolveResult, rejectResult) => {
		let child: ChildProcess;
		try { child = launch('docker', [...args], { stdio: ['ignore', 'pipe', 'pipe'] }); } catch (error) { rejectResult(error); return; }
		const stdout: Buffer[] = [], stderr: Buffer[] = [];
		let stdoutBytes = 0, stderrBytes = 0, timedOut = false, aborted = false, closed = false;
		const capture = (chunks: Buffer[], length: number, chunk: Buffer | string): number => {
			const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			const kept = Math.min(maxLogBytes - length, bytes.byteLength);
			if (kept > 0) chunks.push(bytes.subarray(0, kept));
			return length + Math.max(0, kept);
		};
		let killTimer: ReturnType<typeof setTimeout> | undefined;
		let exitTimer: ReturnType<typeof setTimeout> | undefined;
		const terminate = (wasAborted: boolean) => {
			if (closed) return;
			if (wasAborted) aborted = true; else timedOut = true;
			child.kill('SIGTERM');
			if (!killTimer) killTimer = setTimeout(() => {
				if (closed) return;
				child.kill('SIGKILL');
				exitTimer = setTimeout(() => {
					if (closed) return;
					finish();
					rejectResult(new Error('docker_cli_exit_unconfirmed'));
				}, commandKillGraceMs);
			}, commandKillGraceMs);
		};
		const timer = setTimeout(() => terminate(false), options.timeoutMs);
		const onAbort = () => terminate(true);
		options.signal?.addEventListener('abort', onAbort, { once: true });
		child.stdout?.on('data', (chunk: Buffer | string) => { stdoutBytes = capture(stdout, stdoutBytes, chunk); });
		child.stderr?.on('data', (chunk: Buffer | string) => { stderrBytes = capture(stderr, stderrBytes, chunk); });
		const finish = () => { closed = true; clearTimeout(timer); if (killTimer) clearTimeout(killTimer); if (exitTimer) clearTimeout(exitTimer); options.signal?.removeEventListener('abort', onAbort); };
		child.once('error', (error) => { finish(); rejectResult(error); });
		child.once('close', (code, signal) => { finish(); resolveResult({ code, signal, timedOut, aborted, stdout: Buffer.concat(stdout, stdoutBytes).toString('utf8'), stderr: Buffer.concat(stderr, stderrBytes).toString('utf8') }); });
	});
}
