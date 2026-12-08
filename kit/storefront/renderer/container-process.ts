import { createHash } from 'node:crypto';
import { compileSourceKey, verifyCompileSource, COMPILE_SOURCE_MAX_BYTES } from 'aisles-core/compile-jobs';
import { RENDERED_EVIDENCE_LIMITS } from 'aisles-core';
import { validateReviewTable } from 'aisles-core/draft-review';
import { parseRenderedValidationInput } from 'aisles-core/rendered-validation-input';

import type { ImmutableObjectStore, RenderAttempt, RenderedFile, RendererInput, RendererProcess } from './coordinator.js';

const image = /^(?:sha256:[0-9a-f]{64}|registry\.cloudflare\.com\/[a-z0-9._/-]+@sha256:[0-9a-f]{64})$/;
const localImage = /^cloudflare-dev\/[a-z0-9._/-]+:[a-z0-9._-]+$/;
const attempt = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const safePath = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 1024 && !/[\\\u0000-\u001f\u007f]/.test(value) && value.split('/').every(part => part && part !== '.' && part !== '..');
const text = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const label = (value: string) => createHash('sha256').update(value).digest('hex');
const inputLimit = Math.ceil((RENDERED_EVIDENCE_LIMITS.artifactBytes + COMPILE_SOURCE_MAX_BYTES) * 4 / 3) + 4096;
const recordLimit = Math.ceil(RENDERED_EVIDENCE_LIMITS.artifactBytes * 4 / 3) + 4096;
const diagnosticsLimit = 256 * 1024;

export type ImmutableRendererImage = Readonly<{ image: string; rendererVersion: string; capabilityReference: string }>;

/**
 * Direct Container adapter. Full ownership remains durable-state data; short
 * labels only allow safe selection of that exact saved identity at restart.
 */
export class DirectContainerRendererProcess implements RendererProcess {
	private readonly stopping = new Map<string, Promise<boolean>>();
	constructor(private readonly container: Container, private readonly binding: ImmutableRendererImage, private readonly objects: Pick<ImmutableObjectStore, 'get'>, private readonly options: { localFixture?: true } = {}) {
		if (!this.validImage(binding.image) || !Object.values(container.images).includes(binding.image) || !binding.rendererVersion || binding.rendererVersion.length > 256 || !binding.capabilityReference || binding.capabilityReference.length > 256) throw new Error('invalid_renderer_image_binding');
	}

	describeAttempt(input: RendererInput, attemptId: string): RenderAttempt {
		if (!attempt.test(attemptId) || input.renderer_version !== this.binding.rendererVersion || input.capability_reference !== this.binding.capabilityReference) throw new Error('invalid_renderer_attempt');
		const owner = `${input.job_id}:${input.claim_id}:${attemptId}`;
		return { attemptId, owner, image: this.binding.image, rendererVersion: this.binding.rendererVersion, capabilityReference: this.binding.capabilityReference };
	}

	async render(input: RendererInput, attemptId: string, signal: AbortSignal): Promise<readonly RenderedFile[]> {
		if (parseRenderedValidationInput(input, { jobId: input.job_id, claimId: input.claim_id }) === null) throw new Error('invalid_renderer_attempt');
		const owned = this.describeAttempt(input, attemptId);
		const source = await this.exactSource(input);
		if (signal.aborted) throw new Error('renderer_aborted');
		const before = await this.inspectOwned(owned);
		if (before === undefined) throw new Error('renderer_container_inspect_unavailable');
		if (before) throw new Error('renderer_container_prior_process_unconfirmed');
		if (signal.aborted) throw new Error('renderer_aborted');
		this.container.start({ image: owned.image, entrypoint: ['sleep', 'infinity'], enableInternet: false, labels: this.labels(owned) });
		const exited = this.container.monitor().then(() => { throw new Error('renderer_container_terminated'); }, () => { throw new Error('renderer_container_terminated'); });
		void exited.catch(() => {});
		const execAbort = new AbortController();
		const abortExec = () => execAbort.abort();
		let abortOutput!: () => void;
		const deadline = new Promise<never>((_resolve, reject) => { abortOutput = () => reject(new Error('renderer_aborted')); });
		void deadline.catch(() => {});
		signal.addEventListener('abort', abortOutput, { once: true });
		try {
			const startup = new AbortController();
			try { await Promise.race([this.waitForOwnedStartup(owned, AbortSignal.any([signal, startup.signal])), exited]); }
			finally { startup.abort(); }
			if (signal.aborted) throw new Error('renderer_aborted');
			signal.addEventListener('abort', abortExec, { once: true });
			const process = await this.container.exec(['node', '/app/renderer-container-entry.mjs'], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', signal: execAbort.signal });
			// Native exec signals must never be aborted after exitCode settles.
			// The original deadline still bounds input/output and exact cleanup.
			const processExited = process.exitCode.finally(() => signal.removeEventListener('abort', abortExec));
			void processExited.catch(() => {});
			if (!process.stdin || !process.stdout || !process.stderr) throw new Error('renderer_container_stream_unavailable');
			const payload = JSON.stringify({ table: toBase64(source.table), source: toBase64(source.snapshot), identity: { clientId: input.client_id, compileJobId: input.compile_job_id, tableVersion: input.table_version, contentHash: input.content_hash, sourceDigest: input.source_digest } });
			if (text.encode(payload).byteLength > inputLimit) throw new Error('renderer_container_input_limit');
			const output = Promise.all([readFiles(process.stdout), readBounded(process.stderr, diagnosticsLimit), processExited]);
			void output.catch(() => {});
			const writing = (async () => { const writer = process.stdin!.getWriter(); await writer.write(text.encode(payload)); await writer.close(); })();
			await Promise.race([writing, exited, deadline]);
			const [files, stderr, exitCode] = await Promise.race([output, exited, deadline]);
			if (exitCode !== 0 || signal.aborted) throw new Error(`renderer_container_execution_failed:${decoder.decode(stderr).slice(-4096)}`);
			return files;
		} finally {
			// This attempt object is captured, so an old completion cannot target a
			// later attempt even if a caller retries after its own failure.
			try { await this.confirmedStopped(owned); }
			finally { signal.removeEventListener('abort', abortExec); signal.removeEventListener('abort', abortOutput); }
		}
	}

	async confirmedStopped(recorded?: RenderAttempt): Promise<boolean> {
		if (!recorded || !this.validAttempt(recorded)) return false;
		const pending = this.stopping.get(recorded.owner);
		if (pending) return pending;
		const stopping = this.stopExact(recorded).finally(() => { this.stopping.delete(recorded.owner); });
		this.stopping.set(recorded.owner, stopping);
		return stopping;
	}

	private async stopExact(recorded: RenderAttempt): Promise<boolean> {
		const current = await this.inspectOwned(recorded);
		if (current === undefined) return false;
		if (!current) return true;
		try { await this.container.destroy(); } catch { return false; }
		const after = await this.inspectOwned(recorded);
		return after === false;
	}

	private labels(owned: RenderAttempt): Record<string, string> { return { 'ar.owner': label(owned.owner), 'ar.image': label(owned.image), 'ar.attempt': label(owned.attemptId) }; }
	private validImage(value: string): boolean { return image.test(value) || (this.options.localFixture === true && localImage.test(value)); }
	/** A saved attempt may predate the current image binding. It can only be stopped, never started. */
	private validAttempt(value: RenderAttempt): boolean {
		return attempt.test(value.attemptId)
			&& typeof value.owner === 'string' && value.owner.length > 0 && value.owner.length <= 512
			&& this.validImage(value.image)
			&& typeof value.rendererVersion === 'string' && value.rendererVersion.length > 0 && value.rendererVersion.length <= 256
			&& typeof value.capabilityReference === 'string' && value.capabilityReference.length > 0 && value.capabilityReference.length <= 256;
	}
	private async waitForOwnedStartup(owned: RenderAttempt, signal: AbortSignal): Promise<void> {
		while (!signal.aborted) {
			let info: ContainerInfo | null;
			try { info = await this.container.inspect(); } catch { break; }
			if (info) {
				if (info.image !== '' && info.image !== owned.image) break;
				if (Object.entries(this.labels(owned)).some(([key, value]) => info.labels[key] !== undefined && info.labels[key] !== value)) break;
				if (info.image === owned.image && this.ownedLabels(info, owned)) return;
			}
			// The API reports an empty image during startup (and for snapshots).
			// Wait for the actual pin; labels alone never admit execution.
			await startupPause(signal);
		}
		throw new Error(signal.aborted ? 'renderer_aborted' : 'renderer_container_start_unconfirmed');
	}
	private ownedLabels(info: ContainerInfo, owned: RenderAttempt): boolean { return Object.entries(this.labels(owned)).every(([key, value]) => info.labels[key] === value); }
	/** false: absent; true: exact owned process; undefined: foreign/unknown/uninspectable. */
	private async inspectOwned(owned: RenderAttempt): Promise<boolean | undefined> {
		let info: ContainerInfo | null; try { info = await this.container.inspect(); } catch { return undefined; }
		if (info === null) return false;
		if (!this.ownedLabels(info, owned)) return undefined;
		// inspect() returns an empty image while a container starts or comes from a
		// snapshot. Full saved labels still identify this exact attempt, but are
		// never sufficient to admit exec or start a new process.
		return info.image === owned.image || info.image === '' ? true : undefined;
	}

	private async exactSource(input: RendererInput): Promise<{ table: Uint8Array; snapshot: Uint8Array }> {
		const tableBytes = await this.objects.get(input.artifact_key);
		if (!tableBytes || tableBytes.byteLength < 1 || tableBytes.byteLength > RENDERED_EVIDENCE_LIMITS.artifactBytes) throw new Error('renderer_source_limit');
		let raw: unknown; try { raw = JSON.parse(decoder.decode(tableBytes)); } catch { throw new Error('renderer_source_invalid'); }
		const table = await validateReviewTable(raw, { clientId: input.client_id, tableVersion: input.table_version });
		if (!table || table.contentHash !== input.content_hash || table.builtFrom.approvedCopySet !== input.source_digest) throw new Error('renderer_source_identity_refused');
		const snapshot = await this.objects.get(compileSourceKey(input.client_id, input.source_digest));
		if (!snapshot || snapshot.byteLength < 1 || snapshot.byteLength > COMPILE_SOURCE_MAX_BYTES || !await verifyCompileSource(snapshot, table)) throw new Error('renderer_compile_source_refused');
		return { table: tableBytes, snapshot };
	}
}

function startupPause(signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		const abort = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(new Error('renderer_aborted')); };
		const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, 100);
		signal.addEventListener('abort', abort, { once: true });
		if (signal.aborted) abort();
	});
}

async function readBounded(stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> { const reader = stream.getReader(); const parts: Uint8Array[] = []; let total = 0; try { while (true) { const next = await reader.read(); if (next.done) break; total += next.value.byteLength; if (total > limit) { await reader.cancel(); throw new Error('renderer_container_output_limit'); } parts.push(next.value); } } finally { reader.releaseLock(); } const out = new Uint8Array(total); let offset = 0; for (const part of parts) { out.set(part, offset); offset += part.byteLength; } return out; }
function toBase64(bytes: Uint8Array): string { return Buffer.from(bytes).toString('base64'); }
/** One bounded record at a time avoids retaining a whole base64 JSON bundle. */
async function readFiles(stream: ReadableStream<Uint8Array>): Promise<RenderedFile[]> {
	const reader = stream.getReader(); const files: RenderedFile[] = []; const seen = new Set<string>();
	let total = 0, complete = false, parts: Uint8Array[] = [], size = 0;
	const accept = (bytes: Uint8Array) => {
		let value: Record<string, unknown>;
		try { value = JSON.parse(decoder.decode(bytes)); } catch { throw new Error('renderer_container_output_invalid'); }
		if (!value || typeof value !== 'object' || Array.isArray(value) || complete) throw new Error('renderer_container_output_invalid');
		if (value.complete === true) {
			if (Object.keys(value).sort().join(',') !== 'complete,files,total' || value.files !== files.length || value.total !== total) throw new Error('renderer_container_output_invalid');
			complete = true; return;
		}
		if (Object.keys(value).sort().join(',') !== 'bytes,path' || !safePath(value.path) || seen.has(value.path) || typeof value.bytes !== 'string') throw new Error('renderer_container_output_invalid');
		if (value.path !== 'evidence.json' && value.path !== 'rendered.json' && value.path !== 'previews/index.json' && !/^previews\/pages\/.*\.html$/.test(value.path)) throw new Error('renderer_container_output_invalid');
		const decoded = new Uint8Array(Buffer.from(value.bytes, 'base64'));
		if (Buffer.from(decoded).toString('base64') !== value.bytes) throw new Error('renderer_container_output_invalid');
		if (decoded.byteLength < 1 || decoded.byteLength > RENDERED_EVIDENCE_LIMITS.artifactBytes || (total += decoded.byteLength) > RENDERED_EVIDENCE_LIMITS.totalBytes || files.length >= RENDERED_EVIDENCE_LIMITS.pages + 3) throw new Error('renderer_container_output_limit');
		seen.add(value.path); files.push({ path: value.path, bytes: decoded });
	};
	try {
		while (true) {
			const next = await reader.read(); if (next.done) break;
			let start = 0;
			while (start < next.value.byteLength) {
				const newline = next.value.indexOf(10, start); const end = newline < 0 ? next.value.byteLength : newline;
				const piece = next.value.subarray(start, end); size += piece.byteLength;
				if (size > recordLimit || parts.length >= RENDERED_EVIDENCE_LIMITS.chunksPerArtifact) throw new Error('renderer_container_output_limit');
				parts.push(piece);
				if (newline >= 0) { const bytes = new Uint8Array(size); let offset = 0; for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; } accept(bytes); parts = []; size = 0; }
				start = end + (newline < 0 ? 0 : 1);
			}
		}
		if (size || !complete || !['evidence.json', 'rendered.json', 'previews/index.json'].every(path => seen.has(path))) throw new Error('renderer_container_output_invalid');
		return files;
	} catch (error) { void reader.cancel().catch(() => {}); throw error; } finally { reader.releaseLock(); }
}
