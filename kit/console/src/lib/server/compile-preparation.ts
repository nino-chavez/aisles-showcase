import { resolveOperatorAuthority, type OperatorAuthority } from './operator-authority.js';
import { canonicalJson } from './copy-import.js';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CompileZoneTestsSchema, FrozenCatalogSnapshotSchema } from 'aisles-core';
import { BrandConfigSchema, CopyVariantSchema, FactIdSchema, PageManifestSchema } from 'aisles-core/drafts';
import { READ_DEADLINE_EXPIRED, readWithinDeadline } from './read-deadline.js';

const MAX_BODY_BYTES = 16_384;
const headers = { 'Cache-Control': 'no-store' };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sha256 = /^[0-9a-f]{64}$/;
const MAX_RESPONSE_BYTES = 1_048_576;
const RPC_DEADLINE_MS = 5_000;
const utcDate = /^\d{4}-\d{2}-\d{2}$/;
function validDate(value: unknown): value is string {
	if (typeof value !== 'string' || !utcDate.test(value)) return false;
	const date = new Date(`${value}T00:00:00.000Z`);
	return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function validTimestamp(value: unknown): value is string {
	if (typeof value !== 'string') return false;
	const match = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
	return match !== null && validDate(match[1]) && Number.isFinite(Date.parse(value));
}
const sameAuthority = (a: OperatorAuthority, b: OperatorAuthority) => a.clientId === b.clientId && a.userId === b.userId && a.sessionId === b.sessionId && a.role === b.role;
const refusal = (status: number, reason: string) => Response.json({ ok: false, reason }, { status, headers });

type PreparedRow = {
	input_id: string; client_id: string; request_id: string; source_import_id: string;
	source_hash: string; digest: string; prepared_at: string; as_of: string;
	snapshot: unknown; snapshot_json: string; current: boolean; stale_reason: string | null;
};

async function boundedJson(request: Request): Promise<unknown> {
	if (!request.body) throw new Error('invalid_request');
	const controller = new AbortController();
	const reader = request.body.getReader(); const chunks: Uint8Array[] = []; let length = 0;
	let failure: unknown;
	const read = async () => {
		const abort = new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => reject(new Error('request_timeout')), { once: true }));
		try { while (true) { const chunk = await Promise.race([reader.read(), abort]); if (chunk.done) break; length += chunk.value.byteLength; if (chunks.length >= 32 || length > MAX_BODY_BYTES) throw new Error('request_too_large'); chunks.push(chunk.value); } }
		catch (error) { failure = error; await reader.cancel(error).catch(() => undefined); throw error; }
		finally { reader.releaseLock(); }
	};
	const result = await readWithinDeadline(read, { timeoutMs: RPC_DEADLINE_MS, signal: request.signal });
	if (result === READ_DEADLINE_EXPIRED) { controller.abort(); throw failure ?? new Error('request_timeout'); }
	const bytes = new Uint8Array(length); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
	return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

type CompileSelection = { kind: 'configuration' | 'freedom' | 'zone_tests'; proposalId: string; revision: number; digest: string };
type Command = { requestId: string; expectedImportId: string; selection?: CompileSelection };

function selection(value: unknown): CompileSelection | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	if (Object.keys(record).length !== 4 || (record.kind !== 'configuration' && record.kind !== 'freedom' && record.kind !== 'zone_tests') || typeof record.proposalId !== 'string' || !uuid.test(record.proposalId)
		|| typeof record.revision !== 'number' || !Number.isSafeInteger(record.revision) || record.revision < 1 || (record.kind === 'freedom' && record.revision !== 1) || typeof record.digest !== 'string' || !sha256.test(record.digest)) return null;
	return { kind: record.kind, proposalId: record.proposalId, revision: record.revision, digest: record.digest };
}

function command(value: unknown): Command | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	if (![2, 3].includes(Object.keys(record).length)
		|| typeof record.requestId !== 'string' || record.requestId.length < 1 || record.requestId.length > 128 || record.requestId.trim() !== record.requestId || typeof record.expectedImportId !== 'string' || !uuid.test(record.expectedImportId)) return null;
	if (!Object.keys(record).every(key => key === 'requestId' || key === 'expectedImportId' || key === 'selection')) return null;
	if (!Object.hasOwn(record, 'selection')) return { requestId: record.requestId, expectedImportId: record.expectedImportId };
	const saved = selection(record.selection); return saved ? { requestId: record.requestId, expectedImportId: record.expectedImportId, selection: saved } : null;
}

async function parsePreparedRow(value: unknown, clientId: string, expected: { requestId?: string; importId?: string; inputId?: string; selection?: CompileSelection } = {}): Promise<PreparedRow> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid prepared input');
	if (new TextEncoder().encode(JSON.stringify(value)).byteLength > MAX_RESPONSE_BYTES) throw new Error('prepared input exceeds response bound');
	const row = value as Record<string, unknown>;
	if (row.client_id !== clientId || typeof row.input_id !== 'string' || !uuid.test(row.input_id) || typeof row.source_import_id !== 'string' || !uuid.test(row.source_import_id)
		|| typeof row.request_id !== 'string' || row.request_id.length < 1 || row.request_id.length > 128 || row.request_id.trim() !== row.request_id
		|| typeof row.source_hash !== 'string' || !sha256.test(row.source_hash) || typeof row.digest !== 'string' || !sha256.test(row.digest) || !validTimestamp(row.prepared_at)
		|| !validDate(row.as_of) || typeof row.current !== 'boolean'
		|| (row.current ? row.stale_reason !== null : typeof row.stale_reason !== 'string' || row.stale_reason.length === 0)
		|| (expected.requestId !== undefined && row.request_id !== expected.requestId) || (expected.importId !== undefined && row.source_import_id !== expected.importId) || (expected.inputId !== undefined && row.input_id !== expected.inputId)) throw new Error('invalid prepared input');
	const source = parseCompileDraftSource(row as PreparedRow);
	const snapshot = row.snapshot as Record<string, unknown>;
	if (snapshot.sourceImportId !== row.source_import_id || snapshot.sourceHash !== row.source_hash || source.manifest.clientId !== clientId || source.brandConfig.clientId !== clientId || source.copyVariants.some((variant) => variant.clientId !== clientId || variant.status !== 'approved' || variant.approval === null)) throw new Error('invalid prepared input');
	// Hash the exact database serialization; JSONB spacing/key order must not be
	// reconstructed in JavaScript. Canonical comparison then binds both views.
	const hash = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), byte => byte.toString(16).padStart(2, '0')).join('');
	if (typeof row.snapshot_json !== 'string' || await hash(row.snapshot_json) !== row.digest || canonicalJson(JSON.parse(row.snapshot_json)) !== canonicalJson(snapshot)) throw new Error('invalid prepared input digest');
	const input = snapshot.sourceInput as Record<string, unknown> | undefined;
	if (!input || typeof input.payloadJson !== 'string' || typeof input.manifestJson !== 'string' || typeof input.configJson !== 'string' || await hash(input.payloadJson) !== row.source_hash) throw new Error('invalid prepared input source');
	const payload = JSON.parse(input.payloadJson);
	if (payload.sourceClientId !== clientId || payload.manifestJson !== input.manifestJson || payload.configJson !== input.configJson || canonicalJson(JSON.parse(input.manifestJson)) !== canonicalJson(snapshot.manifest)) throw new Error('invalid prepared input source');
	const baseConfig = BrandConfigSchema.parse(JSON.parse(input.configJson));
	if (baseConfig.clientId !== clientId) throw new Error('invalid prepared input source');
	const payloadCatalog = Object.hasOwn(payload, 'catalogSnapshot') ? FrozenCatalogSnapshotSchema.parse(payload.catalogSnapshot) : undefined;
	const snapshotCatalog = Object.hasOwn(snapshot, 'catalogSnapshot') ? FrozenCatalogSnapshotSchema.parse(snapshot.catalogSnapshot) : undefined;
	const inputCatalog = Object.hasOwn(input, 'catalogSnapshot') ? FrozenCatalogSnapshotSchema.parse(input.catalogSnapshot) : undefined;
	if (canonicalJson(payloadCatalog) !== canonicalJson(inputCatalog) || canonicalJson(payloadCatalog) !== canonicalJson(snapshotCatalog)) throw new Error('invalid prepared input catalog');
	const hasSelection = ['selection', 'selectedConfiguration', 'selectedZoneTests', 'zoneTests'].some(key => Object.hasOwn(snapshot, key));
	if (expected.selection && !hasSelection) throw new Error('missing requested selection');
	if (!expected.selection && expected.requestId && hasSelection) throw new Error('unexpected selection');
	if (!hasSelection) {
		if (canonicalJson(JSON.parse(input.configJson)) !== canonicalJson(snapshot.brandConfig)) throw new Error('invalid prepared input source');
	} else {
		const saved = selection(snapshot.selection);
		if (!saved) throw new Error('invalid prepared input selection');
		if (saved.kind === 'zone_tests') {
			const selected = snapshot.selectedZoneTests;
			if (Object.hasOwn(snapshot, 'selectedConfiguration') || !Object.hasOwn(snapshot, 'zoneTests') || !selected || typeof selected !== 'object' || Array.isArray(selected) || Object.keys(selected).length !== 2) throw new Error('invalid prepared test selection');
			const record = selected as Record<string, unknown>;
			if (typeof record.definitionsJson !== 'string' || record.digest !== saved.digest || await hash(record.definitionsJson) !== saved.digest) throw new Error('invalid prepared test digest');
			const definitions = CompileZoneTestsSchema.parse(JSON.parse(record.definitionsJson));
			if (definitions.length === 0 || canonicalJson(JSON.parse(record.definitionsJson)) !== canonicalJson(definitions) || canonicalJson(definitions) !== canonicalJson(snapshot.zoneTests) || canonicalJson(JSON.parse(input.configJson)) !== canonicalJson(snapshot.brandConfig)) throw new Error('invalid prepared test source');
		} else {
			const selected = snapshot.selectedConfiguration;
			if (Object.hasOwn(snapshot, 'zoneTests') || Object.hasOwn(snapshot, 'selectedZoneTests') || !selected || typeof selected !== 'object' || Array.isArray(selected) || Object.keys(selected).length !== 2) throw new Error('invalid prepared input selection');
			const record = selected as Record<string, unknown>;
			if (typeof record.configJson !== 'string' || record.digest !== saved.digest || await hash(record.configJson) !== saved.digest) throw new Error('invalid prepared input selection');
			const selectedConfig = BrandConfigSchema.parse(JSON.parse(record.configJson));
			if (selectedConfig.clientId !== clientId || selectedConfig.configVersion.length > 128 || canonicalJson(selectedConfig) !== canonicalJson(snapshot.brandConfig)) throw new Error('invalid prepared input selection');
		}
		if (expected.selection && (saved.kind !== expected.selection.kind || saved.proposalId !== expected.selection.proposalId || saved.revision !== expected.selection.revision || saved.digest !== expected.selection.digest)) throw new Error('prepared input selection does not match request');
	}
	return row as PreparedRow;
}

function parseCompileDraftSource(row: Pick<PreparedRow, 'snapshot' | 'as_of'>) {
	if (!row.snapshot || typeof row.snapshot !== 'object' || Array.isArray(row.snapshot)) throw new Error('prepared input is stale');
	const snapshot = row.snapshot as Record<string, unknown>;
	const manifest = PageManifestSchema.parse(snapshot.manifest);
	const brandConfig = BrandConfigSchema.parse(snapshot.brandConfig);
	const copyVariants = CopyVariantSchema.array().min(1).parse(snapshot.copyVariants);
	const declaredFacts = FactIdSchema.array().parse(snapshot.declaredFacts ?? []);
	if (new Set(declaredFacts).size !== declaredFacts.length) throw new Error('invalid declared facts');
	if (snapshot.asOf !== row.as_of || !validDate(row.as_of)) throw new Error('invalid prepared input date');
	return { manifest, brandConfig, copyVariants, asOf: row.as_of, declaredFacts,
		...(Object.hasOwn(snapshot, 'catalogSnapshot') ? { catalogSnapshot: FrozenCatalogSnapshotSchema.parse(snapshot.catalogSnapshot) } : {}),
		...(Object.hasOwn(snapshot, 'zoneTests') ? { zoneTests: CompileZoneTestsSchema.parse(snapshot.zoneTests) } : {}) };
}

/** A snapshot is evidence, not a reusable freshness grant. Read authority and
 * current source from the database at every compiler consumption boundary. */
export async function loadCurrentCompileDraftSource(supabase: SupabaseClient, clientId: string, inputId: string) {
	if (!clientId || clientId.trim() !== clientId || clientId.length > 128 || clientId.includes('/') || !uuid.test(inputId)) throw new Error('invalid compile input lookup');
	const result = await readWithinDeadline(() => supabase.rpc('read_copy_compile_input', { p_client_id: clientId, p_input_id: inputId }));
	if (result === READ_DEADLINE_EXPIRED) throw new Error('compile input revalidation unavailable');
	if (result.error) throw new Error('compile input revalidation refused');
	if (!Array.isArray(result.data) || result.data.length !== 1) throw new Error('compile input revalidation unknown');
	const row = await parsePreparedRow(result.data[0], clientId, { inputId });
	if (!row.current) throw new Error('prepared input is stale');
	return parseCompileDraftSource(row);
}

function statusFor(error: unknown): number {
	const message = String(error ?? '').toLowerCase();
	if (message.includes('authority') || message.includes('not found')) return 403;
	if (message.includes('stale') || message.includes('replay conflict') || message.includes('source head')) return 409;
	if (message.includes('empty') || message.includes('invalid') || message.includes('validation') || message.includes('eligible')) return 422;
	return 503;
}

/** The route supplies store identity; callers can name only an idempotency key/head or one prepared input. */
export async function handleCompilePreparation(request: Request, clientId: string, supabase: SupabaseClient | undefined): Promise<Response> {
	if (!clientId || clientId.length > 128 || clientId.trim() !== clientId || /[\\/\x00-\x1f\x7f]/.test(clientId) || clientId === '.' || clientId === '..') return refusal(400, 'invalid_store');
	if (request.method !== 'GET' && request.method !== 'POST') return refusal(405, 'method_not_allowed');
	if (!supabase) return refusal(401, 'sign_in_required');
	try {
		if (request.method === 'POST') {
			if (new URL(request.url).search) return refusal(400, 'invalid_request');
			if (request.headers.get('origin') !== new URL(request.url).origin) return refusal(403, 'invalid_origin');
			if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refusal(415, 'json_required');
			let body: unknown; try { body = await boundedJson(request); } catch (cause) { return refusal(cause instanceof Error && cause.message === 'request_too_large' ? 413 : 400, 'invalid_request'); }
			const parsed = command(body); if (!parsed) return refusal(400, 'invalid_request');
			const before = await resolveOperatorAuthority(supabase, clientId);
			if (!before.ok || !['operator', 'principal'].includes(before.authority.role)) return refusal(403, 'compile_authority_required');
			const result = await readWithinDeadline(() => supabase.rpc(parsed.selection ? 'prepare_selected_compile_input' : 'prepare_copy_compile_input', parsed.selection
				? { p_client_id: clientId, p_request_id: parsed.requestId, p_expected_import_id: parsed.expectedImportId, p_selection: parsed.selection }
				: { p_client_id: clientId, p_request_id: parsed.requestId, p_expected_import_id: parsed.expectedImportId }));
			if (result === READ_DEADLINE_EXPIRED) return refusal(503, 'result_unknown_retry_same_request');
			if (result.error) return refusal(statusFor(result.error.message), 'compile_preparation_refused');
			if (!Array.isArray(result.data) || result.data.length !== 1) return refusal(503, 'result_unknown_retry_same_request');
			const preparedInput = await parsePreparedRow(result.data[0], clientId, { requestId: parsed.requestId, importId: parsed.expectedImportId, selection: parsed.selection });
			const after = await resolveOperatorAuthority(supabase, clientId);
			if (!after.ok || !sameAuthority(before.authority, after.authority)) return refusal(503, 'result_unknown_retry_same_request');
			return Response.json({ ok: true, kind: 'prepared_compile_input', preparedInput }, { headers });
		}
		const parsedUrl = new URL(request.url); const keys = [...parsedUrl.searchParams.keys()]; const inputId = parsedUrl.searchParams.get('inputId');
		if (keys.length !== 1 || keys[0] !== 'inputId' || !inputId || !uuid.test(inputId)) return refusal(400, 'invalid_request');
		const before = await resolveOperatorAuthority(supabase, clientId);
		if (!before.ok || !['operator', 'principal'].includes(before.authority.role)) return refusal(403, 'compile_authority_required');
		const result = await readWithinDeadline(() => supabase.rpc('read_copy_compile_input', { p_client_id: clientId, p_input_id: inputId }));
		if (result === READ_DEADLINE_EXPIRED) return refusal(503, 'result_unknown_retry_same_request');
		if (result.error) return refusal(statusFor(result.error.message), 'compile_input_read_refused');
		if (!Array.isArray(result.data) || result.data.length !== 1) return refusal(503, 'result_unknown_retry_same_request');
		const preparedInput = await parsePreparedRow(result.data[0], clientId, { inputId });
		const after = await resolveOperatorAuthority(supabase, clientId);
		if (!after.ok || !sameAuthority(before.authority, after.authority)) return refusal(503, 'result_unknown_retry_same_request');
		return Response.json({ ok: true, kind: 'prepared_compile_input', preparedInput }, { headers });
	} catch { return refusal(503, 'result_unknown_retry_same_request'); }
}
