import {
	ApprovedCopySetSchema,
	StoredBrandConfigSchema,
	LayoutTableSchema,
	PageManifestSchema,
	PreviewIndexSchema,
	copySetKey,
	explainPage,
	manifestKey,
	previewPrefix,
	type BrandConfig,
	type LayoutTable,
	type Pointer,
	type PreviewIndex
} from 'aisles-core/drafts';

import type { Membership } from './auth';
import { ExactPreviewIndexSchema } from 'aisles-core';
import { boundedPreviewInput, loadPinnedArtifact, loadPinnedPreview } from './pinned-preview';
import { READ_DEADLINE_EXPIRED, readWithinDeadline } from './read-deadline';

type ExplainInput = Parameters<typeof explainPage>[0];
export type TableStatus = 'live' | 'published' | 'draft' | 'rendered';
export type StoredTable = { version: string; status: TableStatus };
type StoreTables = { live: string | null; drafts: string[]; versions: StoredTable[] };
type TableLocation = 'published' | 'draft';

export type PreviewLoad =
	| { kind: 'not-found' }
	| { kind: 'empty'; tables: StoreTables }
	/** configurationProblem is set when the failure is the configuration the table was built from. */
	| { kind: 'failure'; tables: StoreTables; message: string; configurationProblem?: 'missing' | 'invalid' }
	| {
			kind: 'ready';
			tables: StoreTables;
			table: LayoutTable;
			status: TableStatus;
			isLive: boolean;
			index: PreviewIndex;
			pages: ReturnType<typeof explainPage>[];
			renderRequestId?: string;
			requestSequence?: string;
		};

export type PreviewPageLoad =
	| { kind: 'not-found' }
	| { kind: 'ready'; bytes: ArrayBuffer };

export type StoredBrandConfigLoad =
	| { kind: 'not-found' }
	| { kind: 'missing' }
	| { kind: 'invalid' }
	| { kind: 'ready'; config: BrandConfig };

type Operator = { readPointer(clientId: string): Promise<Pointer | null> };

function memberOf(memberships: readonly Membership[], clientId: string): boolean {
	return memberships.some((membership) => membership.clientId === clientId);
}

function keySegment(value: string): boolean {
	return value.length > 0 && !value.includes('/');
}

function tableKey(clientId: string, tableVersion: string, kind: 'tables' | 'drafts'): string {
	return `clients/${clientId}/${kind}/${tableVersion}.json`;
}

async function readText(bucket: R2Bucket, key: string): Promise<string | null> {
	const object = await bucket.get(key);
	return object === null ? null : object.text();
}

async function readTable(
	env: Env,
	clientId: string,
	tableVersion: string
): Promise<{ table: LayoutTable; location: TableLocation } | null> {
	if (!keySegment(clientId) || !keySegment(tableVersion)) return null;
	for (const [kind, location] of [
		['tables', 'published'],
		['drafts', 'draft']
	] as const) {
		const text = await readText(env.EDGE_R2, tableKey(clientId, tableVersion, kind));
		if (text === null) continue;
		try {
			const parsed = LayoutTableSchema.safeParse(JSON.parse(text));
			if (parsed.success && parsed.data.clientId === clientId && parsed.data.tableVersion === tableVersion) {
				return { table: parsed.data, location };
			}
		} catch {
			// The table exists but cannot safely be used as a preview source.
		}
	}
	return null;
}

async function storeTables(env: Env, clientId: string, pointer: Pointer | null): Promise<StoreTables> {
	if (!keySegment(clientId)) return { live: null, drafts: [], versions: [] };
	const versions = new Map<string, { location: TableLocation; uploaded: Date }>();
	for (const [kind, location] of [
		['tables', 'published'],
		['drafts', 'draft']
	] as const) {
		const prefix = `clients/${clientId}/${kind}/`;
		let cursor: string | undefined;
		do {
			const listed = await env.EDGE_R2.list({ prefix, limit: 1_000, cursor });
			for (const object of listed.objects) {
				const version = object.key.slice(prefix.length, -'.json'.length);
				if (!keySegment(version)) continue;
				const existing = versions.get(version);
				if (!existing || location === 'published') versions.set(version, { location, uploaded: object.uploaded });
			}
			cursor = listed.truncated ? listed.cursor : undefined;
		} while (cursor);
	}
	const storedVersions: Array<StoredTable & { uploaded: Date }> = [...versions.entries()]
			.map(([version, { location, uploaded }]) => ({
				version,
				status: (pointer?.tableVersion === version ? 'live' : location) as TableStatus,
				uploaded
			}))
			.sort((left, right) => Number(right.status === 'live') - Number(left.status === 'live') || right.uploaded.getTime() - left.uploaded.getTime());
	const choices = storedVersions.map(({ version, status }) => ({ version, status }));
	return {
		live: pointer?.tableVersion ?? null,
		drafts: choices.filter(({ status }) => status === 'draft').map(({ version }) => version),
		versions: choices
	};
}

function parseIndex(text: string, table: LayoutTable): PreviewIndex | null {
	try {
		const parsed = PreviewIndexSchema.safeParse(JSON.parse(text));
		return parsed.success
			&& parsed.data.clientId === table.clientId
			&& parsed.data.tableVersion === table.tableVersion
			&& parsed.data.contentHash === table.contentHash
			? parsed.data
			: null;
	} catch {
		return null;
	}
}

function safePreviewPath(path: string): boolean {
	if (path.startsWith('/') || path.includes('\\') || /%2e/i.test(path)) return false;
	try {
		const decoded = decodeURIComponent(path);
		return !decoded.startsWith('/') && !decoded.includes('\\') && !decoded.split('/').includes('..');
	} catch {
		return false;
	}
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

async function readStoredConfigText(env: Env, key: string): Promise<string | null | undefined> {
	try {
		// Current immutable sources live in R2. Only absent objects may fall back
		// to legacy KV; corrupt or unavailable R2 must not be concealed.
		const object = await readWithinDeadline(() => env.EDGE_R2.get(key));
		if (object === READ_DEADLINE_EXPIRED || object && object.size > 2_000_000) return undefined;
		const text = await readWithinDeadline(() => object ? object.text() : env.EDGE_KV.get(key));
		return text === READ_DEADLINE_EXPIRED || typeof text === 'string' && text.length > 2_000_000 ? undefined : text;
	} catch { return undefined; }
}

/**
 * Reads one immutable configuration for a member store, using the same validation as previews: its shape and identity,
 * not the coherence rules that may have tightened since it was stored (StoredBrandConfigSchema).
 */
export async function loadStoredBrandConfig(
	env: Env,
	memberships: readonly Membership[],
	clientId: string,
	configVersion: string
): Promise<StoredBrandConfigLoad> {
	if (!memberOf(memberships, clientId) || !keySegment(clientId) || !keySegment(configVersion)) {
		return { kind: 'not-found' };
	}
	const key = `clients/${clientId}/configs/${configVersion}.json`;
	const text = await readStoredConfigText(env, key);
	if (text === undefined) return { kind: 'invalid' };
	if (text === null) return { kind: 'missing' };
	const parsed = StoredBrandConfigSchema.safeParse(parseJson(text));
	return parsed.success && parsed.data.clientId === clientId && parsed.data.configVersion === configVersion
		? { kind: 'ready', config: parsed.data }
		: { kind: 'invalid' };
}

type ParsedInputs =
	| { ok: true; input: Omit<ExplainInput, 'page'> }
	| { ok: false; message: string; configurationInvalid: boolean };

function inputProblem(name: string, version: string, parsed: boolean): string {
	return parsed
		? `The stored ${name} filed as ${version} names a different store or version.`
		: `The stored ${name} ${version} used to build this table cannot be read.`;
}

// A stored input fails because it cannot be read or because it is misfiled. Neither is used, and the message names
// which input failed and how. The configuration is read by shape, so one stored before a rule tightened still works.
function parseInputs(table: LayoutTable, configText: string, manifestText: string, copySetText: string): ParsedInputs {
	const { clientId, builtFrom } = table;
	const config = StoredBrandConfigSchema.safeParse(parseJson(configText));
	if (!config.success || config.data.clientId !== clientId || config.data.configVersion !== builtFrom.configVersion) {
		return { ok: false, message: inputProblem('configuration', builtFrom.configVersion, config.success), configurationInvalid: true };
	}
	const manifest = PageManifestSchema.safeParse(parseJson(manifestText));
	if (!manifest.success || manifest.data.clientId !== clientId || manifest.data.manifestVersion !== builtFrom.manifestVersion) {
		return { ok: false, message: inputProblem('page manifest', builtFrom.manifestVersion, manifest.success), configurationInvalid: false };
	}
	const copySet = ApprovedCopySetSchema.safeParse(parseJson(copySetText));
	if (!copySet.success || copySet.data.clientId !== clientId || copySet.data.approvedCopySet !== builtFrom.approvedCopySet) {
		return { ok: false, message: inputProblem('copy set', builtFrom.approvedCopySet, copySet.success), configurationInvalid: false };
	}
	return { ok: true, input: { table, config: config.data, manifest: manifest.data, copySet: copySet.data } };
}

/** Reads exactly the requested member store. Every export checks membership before touching a binding. */
export async function loadPreview(
	env: Env,
	memberships: readonly Membership[],
	clientId: string,
	tableVersion?: string | null
): Promise<PreviewLoad> {
	if (!memberOf(memberships, clientId)) return { kind: 'not-found' };
	if (!keySegment(clientId) || (tableVersion !== null && tableVersion !== undefined && !keySegment(tableVersion))) {
		return { kind: 'not-found' };
	}

	const pointer = await (env.OPERATOR as unknown as Operator).readPointer(clientId);
	const tables = await storeTables(env, clientId, pointer);
	const selectedVersion = tableVersion ?? pointer?.tableVersion;
	if (!selectedVersion) return { kind: 'empty', tables };

	const storedTable = await readTable(env, clientId, selectedVersion);
	if (!storedTable) return { kind: 'failure', tables, message: 'This stored table is unavailable or does not belong to this store.' };
	const { table, location } = storedTable;

	const indexText = await readText(env.EDGE_R2, `${previewPrefix(clientId, selectedVersion)}index.json`);
	if (indexText === null) return { kind: 'failure', tables, message: 'This table has no stored preview index yet.' };
	const index = parseIndex(indexText, table);
	if (!index) return { kind: 'failure', tables, message: 'This stored preview index does not match its table.' };

	const configText = await readStoredConfigText(env, `clients/${clientId}/configs/${table.builtFrom.configVersion}.json`);
	if (configText === undefined) return { kind: 'failure', tables, message: inputProblem('configuration', table.builtFrom.configVersion, false), configurationProblem: 'invalid' };
	if (configText === null) return { kind: 'failure', tables, message: 'The store configuration used to build this table is missing.', configurationProblem: 'missing' };
	const manifestText = await readText(env.EDGE_R2, manifestKey(clientId, table.builtFrom.manifestVersion));
	const copySetText = await readText(env.EDGE_R2, copySetKey(clientId, table.builtFrom.approvedCopySet));
	if (manifestText === null) return { kind: 'failure', tables, message: 'The page manifest used to build this table is missing.' };
	if (copySetText === null) return { kind: 'failure', tables, message: 'The approved copy set used to build this table is missing.' };

	// Each input is parsed and must be the version the table names, for this store: storage has no row-level
	// security, so a misfiled or malformed object fails here instead of explaining this store's pages with it.
	const parsed = parseInputs(table, configText, manifestText, copySetText);
	if (!parsed.ok) {
		return { kind: 'failure', tables, message: parsed.message, ...(parsed.configurationInvalid ? { configurationProblem: 'invalid' as const } : {}) };
	}
	const { input } = parsed;

	try {
		return {
			kind: 'ready',
			tables,
			table,
			status: pointer?.tableVersion === selectedVersion ? 'live' : location,
			isLive: pointer?.tableVersion === selectedVersion,
			index,
			pages: index.pages.map((page) => explainPage({ ...input, page }))
		};
	} catch {
		return { kind: 'failure', tables, message: 'The stored inputs cannot explain this table.' };
	}
}

/** Reads a snapshot only when both the store and its indexed relative path are allowed. */
export async function loadPreviewPage(
	env: Env,
	memberships: readonly Membership[],
	clientId: string,
	tableVersion: string,
	path: string
): Promise<PreviewPageLoad> {
	if (!memberOf(memberships, clientId)) return { kind: 'not-found' };
	if (!keySegment(clientId) || !keySegment(tableVersion) || !safePreviewPath(path)) return { kind: 'not-found' };

	const storedTable = await readTable(env, clientId, tableVersion);
	if (!storedTable) return { kind: 'not-found' };
	const { table } = storedTable;
	const indexText = await readText(env.EDGE_R2, `${previewPrefix(clientId, tableVersion)}index.json`);
	if (indexText === null) return { kind: 'not-found' };
	const index = parseIndex(indexText, table);
	if (!index || !index.pages.some((page) => page.path === path)) return { kind: 'not-found' };

	// The key is derived from an index entry, never from a URL path supplied by the browser.
	const object = await env.EDGE_R2.get(`${previewPrefix(clientId, tableVersion)}${index.pages.find((page) => page.path === path)!.path}`);
	return object === null ? { kind: 'not-found' } : { kind: 'ready', bytes: await object.arrayBuffer() };
}

/** The application reader uses one immutable request for the index, explanation and frames. */
export async function loadRunPreview(env: Env, locals: App.Locals, clientId: string, jobId: string): Promise<PreviewLoad> {
	const tables: StoreTables = { live: null, drafts: [], versions: [] };
	const unavailable = (): PreviewLoad => ({ kind: 'failure', tables, message: 'This exact saved preview or its explanation inputs are unavailable. No other render has been substituted.' });
	const pinned = await loadPinnedPreview(locals, env.EDGE_R2, clientId, jobId);
	if (pinned.kind !== 'ready') return pinned.kind === 'denied' ? { kind: 'not-found' } : unavailable();
	try {
		const [sourceBytes, indexBytes] = await Promise.all([
			loadPinnedArtifact(locals, env.EDGE_R2, clientId, jobId, { kind: 'source' }),
			loadPinnedArtifact(locals, env.EDGE_R2, clientId, jobId, { kind: 'index' })
		]);
		if (!sourceBytes || !indexBytes) return unavailable();
		const decode = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
		const table = LayoutTableSchema.parse(JSON.parse(decode(sourceBytes)));
		const exactIndex = ExactPreviewIndexSchema.parse(JSON.parse(decode(indexBytes)));
		const index = PreviewIndexSchema.parse({ clientId, tableVersion: table.tableVersion, contentHash: table.contentHash,
			renderedAt: exactIndex.renderedAt, pages: exactIndex.pages.map(page => ({
				pageType: page.tuple.pageType, state: page.tuple.state,
				arm: page.tuple.kind === 'zone-test' ? `${page.tuple.testId}: ${page.tuple.arm}${page.tuple.variant === 'page' ? '' : ` / ${page.tuple.variant}`}` : page.tuple.variant === 'page' ? 'table' : page.tuple.variant,
				path: page.path.slice('previews/'.length), zones: page.zones
			})) });
		const [configBytes, manifestBytes, copyBytes, pointer] = await Promise.all([
			boundedPreviewInput(env.EDGE_R2, `clients/${clientId}/configs/${table.builtFrom.configVersion}.json`),
			boundedPreviewInput(env.EDGE_R2, manifestKey(clientId, table.builtFrom.manifestVersion)),
			boundedPreviewInput(env.EDGE_R2, copySetKey(clientId, table.builtFrom.approvedCopySet)),
			readWithinDeadline(() => (env.OPERATOR as unknown as Operator).readPointer(clientId))
		]);
		if (!configBytes || !manifestBytes || !copyBytes) return unavailable();
		const inputs = parseInputs(table, decode(configBytes), decode(manifestBytes), decode(copyBytes)); if (!inputs.ok) return unavailable();
		const live = pointer !== READ_DEADLINE_EXPIRED && pointer?.clientId === clientId && pointer.tableVersion === table.tableVersion
			&& pointer.publication?.rawSourceSha256 === pinned.artifact.render.source.rawSourceSha256;
		const status = live ? 'live' as const : 'rendered' as const;
		tables.live = live ? table.tableVersion : null; tables.versions = [{ version: table.tableVersion, status }];
		return { kind: 'ready', tables, table, status, isLive: live, index,
			pages: index.pages.map(page => explainPage({ ...inputs.input, page })), renderRequestId: jobId, requestSequence: pinned.requestSequence };
	} catch { return unavailable(); }
}
