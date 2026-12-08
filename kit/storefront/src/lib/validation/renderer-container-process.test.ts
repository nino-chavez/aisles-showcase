import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { DirectContainerRendererProcess } from '../../../renderer/container-process.js';
import { compileSourceKey } from 'aisles-core/compile-jobs';
import { validRendererArtifacts } from '../testing/renderer-artifacts.js';
import { savedSourceFixture } from './fixtures/saved-source.js';

const image = `registry.cloudflare.com/test/renderer@sha256:${'a'.repeat(64)}`;
const replacementImage = `registry.cloudflare.com/test/renderer@sha256:${'b'.repeat(64)}`;
const attemptId = '44444444-4444-4444-8444-444444444444';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const binding = { image, rendererVersion: 'linux', capabilityReference: 'base' };
const none = { get: async () => null };
const input = validRendererArtifacts().input;

function container() {
	let info: ContainerInfo | null = null;
	const destroy = vi.fn(async () => { info = null; });
	const inspect = vi.fn(async () => info);
	const native = { images: { renderer: image }, inspect, destroy } as unknown as Container;
	return { native, destroy, inspect, set: (next: ContainerInfo | null) => { info = next; } };
}

describe('direct Container ownership and transport guards', () => {
	it('refuses an unbound image and local development tags without explicit fixture admission', () => {
		const c = container();
		expect(() => new DirectContainerRendererProcess(c.native, { ...binding, image: `sha256:${'b'.repeat(64)}` }, none)).toThrow('invalid_renderer_image_binding');
		const local = { ...c.native, images: { renderer: 'cloudflare-dev/owned:local' } };
		expect(() => new DirectContainerRendererProcess(local, { ...binding, image: 'cloudflare-dev/owned:local' }, none)).toThrow('invalid_renderer_image_binding');
	});
	it('reconstructs ownership from saved identity and observes absence after an exact stop', async () => {
		const c = container(); const first = new DirectContainerRendererProcess(c.native, binding, none);
		const recorded = first.describeAttempt(input, attemptId);
		c.set({ image, labels: { 'ar.owner': hash(recorded.owner), 'ar.image': hash(image), 'ar.attempt': hash(attemptId) } });
		const recovered = new DirectContainerRendererProcess(c.native, binding, none);
		expect(await recovered.confirmedStopped(recorded)).toBe(true);
		expect(c.destroy).toHaveBeenCalledTimes(1); expect(await c.inspect()).toBeNull();
	});
	it('stops a saved exact owner after an adapter image rollout without starting the saved image', async () => {
		const c = container(); const first = new DirectContainerRendererProcess(c.native, binding, none);
		const recorded = first.describeAttempt(input, attemptId);
		c.set({ image, labels: { 'ar.owner': hash(recorded.owner), 'ar.image': hash(image), 'ar.attempt': hash(attemptId) } });
		const start = vi.fn(); const rebound = { ...c.native, images: { renderer: replacementImage }, start } as unknown as Container;
		const replacement = { image: replacementImage, rendererVersion: 'linux-v2', capabilityReference: 'base-v2' };
		const recovered = new DirectContainerRendererProcess(rebound, replacement, none);
		expect(await recovered.confirmedStopped(recorded)).toBe(true);
		expect(c.destroy).toHaveBeenCalledTimes(1); expect(await c.inspect()).toBeNull();
		expect(start).not.toHaveBeenCalled();
		expect(() => recovered.describeAttempt(input, '55555555-5555-4555-8555-555555555555')).toThrow('invalid_renderer_attempt');
	});
	it('stops a saved exact owner while inspect reports its transient empty startup image', async () => {
		const c = container(); const process = new DirectContainerRendererProcess(c.native, binding, none);
		const recorded = process.describeAttempt(input, attemptId);
		c.set({ image: '', labels: { 'ar.owner': hash(recorded.owner), 'ar.image': hash(image), 'ar.attempt': hash(attemptId) } });
		expect(await process.confirmedStopped(recorded)).toBe(true);
		expect(c.destroy).toHaveBeenCalledTimes(1); expect(await c.inspect()).toBeNull();
	});
	it('keeps foreign, missing-image and unavailable inspection fenced without destroying them', async () => {
		const c = container(); const process = new DirectContainerRendererProcess(c.native, binding, none);
		const recorded = process.describeAttempt(input, attemptId);
		c.set({ image, labels: { 'ar.owner': 'foreign' } }); expect(await process.confirmedStopped(recorded)).toBe(false);
		c.set({ image: '', labels: { 'ar.owner': hash(recorded.owner) } }); expect(await process.confirmedStopped(recorded)).toBe(false);
		c.inspect.mockRejectedValueOnce(new Error('unavailable')); expect(await process.confirmedStopped(recorded)).toBe(false);
		expect(c.destroy).not.toHaveBeenCalled(); expect(await process.confirmedStopped()).toBe(false);
	});
	it('does not treat a failed destroy or a still-present process as a confirmed stop', async () => {
		const c = container(); const process = new DirectContainerRendererProcess(c.native, binding, none); const recorded = process.describeAttempt(input, attemptId);
		c.set({ image, labels: { 'ar.owner': hash(recorded.owner), 'ar.image': hash(image), 'ar.attempt': hash(attemptId) } });
		c.destroy.mockRejectedValueOnce(new Error('unavailable')); expect(await process.confirmedStopped(recorded)).toBe(false);
		c.destroy.mockImplementationOnce(async () => {}); expect(await process.confirmedStopped(recorded)).toBe(false);
	});
	it('joins simultaneous old-attempt stop signals and refuses a late signal after a new owner starts', async () => {
		const c = container(); const process = new DirectContainerRendererProcess(c.native, binding, none); const recorded = process.describeAttempt(input, attemptId);
		c.set({ image, labels: { 'ar.owner': hash(recorded.owner), 'ar.image': hash(image), 'ar.attempt': hash(attemptId) } });
		let release!: () => void; const barrier = new Promise<void>(done => { release = done; });
		c.destroy.mockImplementationOnce(async () => { await barrier; c.set(null); });
		const stops = [process.confirmedStopped(recorded), process.confirmedStopped(recorded)];
		await vi.waitFor(() => expect(c.destroy).toHaveBeenCalledTimes(1)); release();
		expect(await Promise.all(stops)).toEqual([true, true]);
		const next = process.describeAttempt(input, '55555555-5555-4555-8555-555555555555');
		c.set({ image, labels: { 'ar.owner': hash(next.owner), 'ar.image': hash(image), 'ar.attempt': hash(next.attemptId) } });
		expect(await process.confirmedStopped(recorded)).toBe(false); expect(c.destroy).toHaveBeenCalledTimes(1);
	});
	it('refuses image capability changes before source reads or startup', async () => {
		const c = container(); const objects = { get: vi.fn(async () => null) }; const process = new DirectContainerRendererProcess(c.native, binding, objects);
		await expect(process.render({ ...input, capability_reference: 'different' }, attemptId, new AbortController().signal)).rejects.toThrow('invalid_renderer_attempt');
		expect(objects.get).not.toHaveBeenCalled(); expect(c.inspect).not.toHaveBeenCalled();
	});
	it('waits for an exact owned startup image before executing the fixed renderer', async () => {
		const saved = savedSourceFixture(); const artifact = validRendererArtifacts();
		const protectedInput = { ...input, content_hash: saved.table.contentHash, source_digest: saved.sourceDigest };
		const objects = { get: async (key: string) => key === protectedInput.artifact_key ? saved.draft : key === compileSourceKey(protectedInput.client_id, protectedInput.source_digest) ? saved.snapshot : null };
		const c = container(); let started = false, observedStarting = false; let monitorDone!: () => void;
		const monitor = new Promise<void>(done => { monitorDone = done; });
		const inspect = c.inspect.getMockImplementation()!; let startupReads = 0;
		c.inspect.mockImplementation(async () => { const current = await inspect(); if (started && current) { startupReads++; if (startupReads === 1) return null; if (startupReads === 2) return { image: '', labels: {} }; if (startupReads === 3) { observedStarting = true; return { ...current, image: '' }; } } return current; });
		const records = artifact.files.map(file => JSON.stringify({ path: file.path, bytes: Buffer.from(file.bytes).toString('base64') }));
		records.push(JSON.stringify({ complete: true, files: artifact.files.length, total: artifact.files.reduce((sum, file) => sum + file.bytes.byteLength, 0) }));
		const exec = vi.fn(async () => ({ stdin: new WritableStream(), stdout: new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(records.join('\n') + '\n')); controller.close(); } }), stderr: new ReadableStream({ start(controller) { controller.close(); } }), exitCode: Promise.resolve(0) }));
		const native = Object.assign(c.native, { start: (options: ContainerStartupOptions) => { started = true; c.set({ image: options.image!, labels: options.labels! }); }, monitor: () => monitor, exec });
		c.destroy.mockImplementationOnce(async () => { c.set(null); monitorDone(); });
		const process = new DirectContainerRendererProcess(native, binding, objects);
		await expect(process.render(protectedInput, attemptId, new AbortController().signal)).resolves.toHaveLength(artifact.files.length);
		expect(observedStarting).toBe(true); expect(exec).toHaveBeenCalledTimes(1); expect(c.destroy).toHaveBeenCalledTimes(1);
	});
	it('bounds stdout while reading stderr concurrently, then stops the exact owned process', async () => {
		const saved = savedSourceFixture(); const protectedInput = { ...input, content_hash: saved.table.contentHash, source_digest: saved.sourceDigest };
		const objects = { get: async (key: string) => key === protectedInput.artifact_key ? saved.draft : key === compileSourceKey(protectedInput.client_id, protectedInput.source_digest) ? saved.snapshot : null };
		const c = container(); let monitorDone!: () => void; const monitor = new Promise<void>(done => { monitorDone = done; });
		const native = Object.assign(c.native, { start: (options: ContainerStartupOptions) => c.set({ image: options.image!, labels: options.labels! }), monitor: () => monitor,
			exec: async () => ({ stdin: new WritableStream(), stdout: new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(12_000_000)); controller.close(); } }), stderr: new ReadableStream({ start(controller) { controller.close(); } }), exitCode: Promise.resolve(0) }),
		});
		c.destroy.mockImplementationOnce(async () => { c.set(null); monitorDone(); });
		const process = new DirectContainerRendererProcess(native, binding, objects);
		await expect(process.render(protectedInput, attemptId, new AbortController().signal)).rejects.toThrow('renderer_container_output_limit');
		expect(c.destroy).toHaveBeenCalledTimes(1);
	});
	it('does not signal an exited process when its output remains open through deadline abort', async () => {
		const saved = savedSourceFixture(); const artifact = validRendererArtifacts();
		const protectedInput = { ...input, content_hash: saved.table.contentHash, source_digest: saved.sourceDigest };
		const objects = { get: async (key: string) => key === protectedInput.artifact_key ? saved.draft : key === compileSourceKey(protectedInput.client_id, protectedInput.source_digest) ? saved.snapshot : null };
		const c = container(); const deadline = new AbortController(); let lateAborts = 0;
		let resolveExit!: (code: number) => void; const exitCode = new Promise<number>(done => { resolveExit = done; });
		let stdout!: ReadableStreamDefaultController<Uint8Array>; let outputClosed = false;
		const closeOutput = () => { if (!outputClosed) { outputClosed = true; stdout.close(); } };
		const records = artifact.files.map(file => JSON.stringify({ path: file.path, bytes: Buffer.from(file.bytes).toString('base64') }));
		records.push(JSON.stringify({ complete: true, files: artifact.files.length, total: artifact.files.reduce((sum, file) => sum + file.bytes.byteLength, 0) }));
		const exec = vi.fn(async (_cmd: string[], options: ContainerExecOptions) => {
			options.signal!.addEventListener('abort', () => { lateAborts++; });
			return { stdin: new WritableStream(), stdout: new ReadableStream<Uint8Array>({ start(controller) { stdout = controller; controller.enqueue(new TextEncoder().encode(records.join('\n') + '\n')); } }), stderr: new ReadableStream({ start(controller) { controller.close(); } }), exitCode };
		});
		const native = Object.assign(c.native, { start: (options: ContainerStartupOptions) => c.set({ image: options.image!, labels: options.labels! }), monitor: () => new Promise<void>(() => {}), exec });
		c.destroy.mockImplementationOnce(async () => { c.set(null); closeOutput(); });
		const process = new DirectContainerRendererProcess(native, binding, objects);
		const rendering = process.render(protectedInput, attemptId, deadline.signal);
		const refused = expect(rendering).rejects.toThrow(/renderer_aborted|renderer_container_execution_failed/);
		try {
			await vi.waitFor(() => expect(exec).toHaveBeenCalledTimes(1));
			resolveExit(0); await Promise.resolve(); await Promise.resolve();
			deadline.abort();
			expect(lateAborts).toBe(0);
		} finally { closeOutput(); await refused; }
		expect(c.destroy).toHaveBeenCalledTimes(1); expect(await c.inspect()).toBeNull();
	});
	it('forwards deadline abort while the exec process is still running and confirms exact cleanup', async () => {
		const saved = savedSourceFixture(); const protectedInput = { ...input, content_hash: saved.table.contentHash, source_digest: saved.sourceDigest };
		const objects = { get: async (key: string) => key === protectedInput.artifact_key ? saved.draft : key === compileSourceKey(protectedInput.client_id, protectedInput.source_digest) ? saved.snapshot : null };
		const c = container(); const deadline = new AbortController(); let aborts = 0;
		let resolveExit!: (code: number) => void; const exitCode = new Promise<number>(done => { resolveExit = done; });
		let stdout!: ReadableStreamDefaultController<Uint8Array>; let closed = false;
		const closeOutput = () => { if (!closed) { closed = true; stdout.close(); } };
		const exec = vi.fn(async (_cmd: string[], options: ContainerExecOptions) => {
			options.signal!.addEventListener('abort', () => { aborts++; resolveExit(137); closeOutput(); });
			return { stdin: new WritableStream(), stdout: new ReadableStream<Uint8Array>({ start(controller) { stdout = controller; } }), stderr: new ReadableStream({ start(controller) { controller.close(); } }), exitCode };
		});
		const native = Object.assign(c.native, { start: (options: ContainerStartupOptions) => c.set({ image: options.image!, labels: options.labels! }), monitor: () => new Promise<void>(() => {}), exec });
		c.destroy.mockImplementationOnce(async () => { c.set(null); resolveExit(137); closeOutput(); });
		const process = new DirectContainerRendererProcess(native, binding, objects);
		const rendering = process.render(protectedInput, attemptId, deadline.signal);
		const refused = expect(rendering).rejects.toThrow();
		await vi.waitFor(() => expect(exec).toHaveBeenCalledTimes(1)); deadline.abort(); await refused;
		expect(aborts).toBe(1); expect(c.destroy).toHaveBeenCalledTimes(1); expect(await c.inspect()).toBeNull();
	});
});
