import assert from 'node:assert/strict';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { roleUrl } from './publication-fixtures.mjs';

/**
 * Transport only. The Linux render bundle is written to the SAME local R2 bucket the Console
 * reads, through the harness-only fixture ingress on the local edge worker. Creates are
 * conditional (never overwrite), like the Core publication bucket. This is not hosted R2.
 */
export function r2ObjectBridge(edge) {
	const target = key => `https://fixture.local/__acceptance/object?key=${encodeURIComponent(key)}`;
	return {
		async get(key) {
			const response = await edge.fetch(target(key));
			if (response.status === 404) return null;
			assert.equal(response.status, 200, `object read ${response.status}`);
			return new Uint8Array(await response.arrayBuffer());
		},
		/** Reads the KV copy of a key (diagnostic). */
		async kvGet(key) {
			const response = await edge.fetch(`${target(key)}&store=kv`);
			if (response.status === 404) return null;
			assert.equal(response.status, 200, `kv read ${response.status}`);
			return await response.text();
		},
		async create(key, bytes) {
			const response = await edge.fetch(target(key), { method: 'PUT', body: bytes, headers: { 'if-none-match': '*' } });
			if (response.status === 409) return false;
			assert.equal(response.status, 201, `object create ${response.status}`);
			return true;
		},
	};
}

function stateStore(file) {
	return {
		async read() { try { return JSON.parse(await readFile(file, 'utf8')); } catch (error) { if (error?.code === 'ENOENT') return null; throw error; } },
		async write(state) { await mkdir(dirname(file), { recursive: true, mode: 0o700 }); const temp = `${file}.${process.pid}.${Date.now()}.tmp`; await writeFile(temp, JSON.stringify(state), { flag: 'wx', mode: 0o600 }); await rename(temp, file); },
	};
}

/**
 * Loads the Storefront renderer source (read-only input) through a task-cached Vite SSR server and
 * drives its real RenderCoordinator + DockerRendererProcess against the pinned image. The restricted
 * `aisles_renderer` login is the only database identity it uses.
 */
export async function startRenderBridge({ storefrontRoot, imageId, output, admin, connect, connection, store, objects }) {
	assert.match(imageId, /^sha256:[a-f0-9]{64}$/, 'renderer image must be an immutable sha256 id');
	const { createServer } = await import('vite');
	const server = await createServer({ root: storefrontRoot, cacheDir: resolve(output, 'vite-cache'), configFile: false, appType: 'custom', logLevel: 'error', server: { middlewareMode: true, watch: null }, ssr: { noExternal: ['aisles-core'] } });
	const role = `release_pub_renderer_${randomUUID().replaceAll('-', '')}`; const password = randomUUID();
	let client; let roleCreated = false; let binding = false;
	try {
		const coordinator = await server.ssrLoadModule(resolve(storefrontRoot, 'renderer/coordinator.ts'));
		const jobs = await server.ssrLoadModule(resolve(storefrontRoot, 'renderer/postgres-jobs.ts'));
		const local = await server.ssrLoadModule(resolve(storefrontRoot, 'renderer/local-process.ts'));
		await admin.unsafe(`create role ${role} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`); roleCreated = true;
		await admin.unsafe(`grant aisles_renderer to ${role}`);
		await admin`insert into private.render_service_bindings(connection_identity,role_oid,client_id,renderer_version,capability_reference) select rolname,oid,${store},'local-kibble-renderer-v1','synthetic release browser renderer capability' from pg_roles where rolname=${role}`; binding = true;
		client = connect(roleUrl(connection, role, password));
		const store_ = new jobs.PostgresRendererJobStore((statement, parameters) => client.unsafe(statement, parameters).then(rows => Array.from(rows)));
		const scratch = resolve(output, 'render-scratch'); await mkdir(scratch, { recursive: true, mode: 0o700 });
		let dockerCreates = 0;
		let renderFailed = false;
		const runner = async (args, options) => { if (args[0] === 'create') dockerCreates++; return local.spawnDocker(args, options); };
		return {
			get dockerCreates() { return dockerCreates; },
			/** One physical render per call; state is per job so a later request never inherits an earlier one. */
			async render(jobId) {
				const process = new local.DockerRendererProcess(imageId, scratch, objects, runner);
				const run = new coordinator.RenderCoordinator(stateStore(resolve(output, 'render-state', `${jobId}.json`)), store_, objects, process);
				const before = dockerCreates;
				try {
					const completion = await run.run(jobId);
					return { completion, physicalRenders: dockerCreates - before };
				} catch (error) { renderFailed = true; throw error; }
			},
			/** The sole local renderer records a fence only after Core selected a passed job. */
			async recordPreviewCutover({ compileJobId, tableVersion, contentHash, sourceDigest, fenceReference }) {
				assert.match(fenceReference, /^local-only-no-legacy-render-writer:/, 'cutover fence must name the local no-legacy-writer condition');
				const rows = await client.unsafe(
					'select * from private.record_render_preview_cutover($1,$2,$3,$4,$5,$6)',
					[store, compileJobId, tableVersion, contentHash, sourceDigest, fenceReference]
				);
				assert.equal(rows.length, 1, 'restricted renderer records one exact preview cutover');
				return rows[0];
			},
			async close() {
				// Preserve failed attempt logs for diagnosis. Successful renders are already
				// hashed into the receipt and stored in R2; only task-owned scratch is removed.
				if (!renderFailed && scratch.startsWith(`${resolve(output)}/`)) await rm(scratch, { recursive: true, force: true }).catch(() => {});
				await client?.end({ timeout: 2 }).catch(() => {});
				await server.close().catch(() => {});
				if (binding) await admin`delete from private.render_service_bindings where connection_identity=${role}`.catch(() => {});
				if (roleCreated) { await admin.unsafe(`revoke aisles_renderer from ${role}`).catch(() => {}); await admin.unsafe(`drop role if exists ${role}`).catch(() => {}); }
			},
		};
	} catch (error) {
		await client?.end({ timeout: 2 }).catch(() => {});
		await server.close().catch(() => {});
		if (binding) await admin`delete from private.render_service_bindings where connection_identity=${role}`.catch(() => {});
		if (roleCreated) { await admin.unsafe(`revoke aisles_renderer from ${role}`).catch(() => {}); await admin.unsafe(`drop role if exists ${role}`).catch(() => {}); }
		throw error;
	}
}
