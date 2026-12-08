import { PointerSchema } from 'aisles-core/drafts';
import { ControlHoldSchema } from 'aisles-core/operator-control';

import { resolveOperatorAuthority, type AuthorityResult, type OperatorAuthority } from './operator-authority';
import { PROTECTED_READ_TIMEOUT_MS, READ_DEADLINE_EXPIRED, readWithinDeadline, type ReadDeadlineOptions } from './read-deadline';

const CACHE_HEADERS = { 'Cache-Control': 'no-store' };
const MAX_CONTROL_READS_PER_INSTANCE = 2;
const MAX_SECTION_INVENTORY_READS_PER_INSTANCE = 2;

type StoreRow = { name: unknown } | null;

export interface StoreContextSupabase {
	auth: { getClaims(): Promise<{ data?: { claims?: unknown } | null; error?: unknown }> };
	rpc(name: string, parameters: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
	from(relation: 'clients'): {
		select(columns: 'name'): {
			eq(column: 'id', value: string): { maybeSingle(): PromiseLike<{ data: StoreRow; error: unknown }> };
		};
	};
}

export interface StoreContextReadReceipt {
	source: string;
	retrievedAt: string | null;
	attemptedAt?: string;
}

export type StoreControlsContext =
	| {
			status: 'available';
			source: StoreContextReadReceipt;
			pointer: ReturnType<typeof PointerSchema.parse>;
			program: ReturnType<typeof ControlHoldSchema.parse>;
			zones: Record<string, ReturnType<typeof ControlHoldSchema.parse>>;
			/** Explicit pointer overrides are sparse; this is the protected current-source inventory. */
			sectionInventory?: { status: 'available'; zones: Record<string, ReturnType<typeof ControlHoldSchema.parse>> }
				| { status: 'unavailable' };
		}
	| { status: 'empty'; source: StoreContextReadReceipt }
	| { status: 'unavailable'; source: StoreContextReadReceipt };

export interface StoreContext {
	store: { clientId: string; name: string; role: OperatorAuthority['role'] };
	storeRead: StoreContextReadReceipt;
	controls: StoreControlsContext;
	storefrontObservation: { status: 'not_observed' };
}

export interface StoreContextDependencies {
	resolveAuthority?: (supabase: StoreContextSupabase, clientId: string, deadline?: ReadDeadlineOptions) => Promise<AuthorityResult>;
	now?: () => Date;
	/** Test-only injection. Production requests always use the five-second default. */
	controlReadTimeoutMs?: number;
	/** Reads the exact current published source after control state has been authenticated. */
	readSectionInventory?: (pointer: ReturnType<typeof PointerSchema.parse>, explicitHolds: Record<string, ReturnType<typeof ControlHoldSchema.parse>>) => Promise<Record<string, ReturnType<typeof ControlHoldSchema.parse>> | null>;
}

/** The read-only part of the Core binding used by this prerequisite. */
export interface StoreContextControlReader {
	readControlState(clientId: string): Promise<unknown>;
}

type NameRead =
	| { status: 'available'; name: string; receipt: StoreContextReadReceipt }
	| { status: 'missing'; receipt: StoreContextReadReceipt }
	| { status: 'unavailable'; receipt: StoreContextReadReceipt };
type ControlRead =
	| { status: 'value'; value: unknown; receipt: StoreContextReadReceipt }
	| { status: 'unavailable'; receipt: StoreContextReadReceipt };
type SectionInventoryRead =
	| { status: 'available'; zones: Record<string, ReturnType<typeof ControlHoldSchema.parse>> }
	| { status: 'unavailable' };

let activeControlReads = 0;
const activeControlClients = new Set<string>();
const controlReads = new WeakMap<StoreContextControlReader, Map<string, Promise<ControlRead>>>();
let activeSectionInventoryReads = 0;
const activeSectionInventoryClients = new Set<string>();

function timestamp(now: () => Date): string { return now().toISOString(); }
function unavailable(source: string, now: () => Date): StoreContextReadReceipt {
	return { source, retrievedAt: null, attemptedAt: timestamp(now) };
}
function isValidClientId(clientId: string): boolean {
	return clientId.length > 0 && clientId.length <= 128 && clientId.trim() === clientId && !clientId.includes('/');
}
function refusal(status: number, reason: string): Response {
	return Response.json({ ok: false, reason }, { status, headers: CACHE_HEADERS });
}
function authorityResponse(result: Exclude<AuthorityResult, { ok: true }>): Response {
	const status = result.code === 'unauthorized' ? 401 : result.code === 'unavailable' || result.code === 'invalid-response' ? 503 : 403;
	return refusal(status, status === 401 ? 'sign_in_required' : status === 503 ? 'authority_unavailable' : 'store_access_denied');
}

async function readStoreName(supabase: StoreContextSupabase, clientId: string, now: () => Date, timeoutMs: number): Promise<NameRead> {
	try {
		const result = await readWithinDeadline(() => supabase.from('clients').select('name').eq('id', clientId).maybeSingle(), { timeoutMs });
		if (result === READ_DEADLINE_EXPIRED) return { status: 'unavailable', receipt: unavailable('supabase.clients.name', now) };
		const { data, error } = result;
		if (error) return { status: 'unavailable', receipt: unavailable('supabase.clients.name', now) };
		const receipt = { source: 'supabase.clients.name', retrievedAt: timestamp(now) };
		return data && typeof data.name === 'string' ? { status: 'available', name: data.name, receipt } : { status: 'missing', receipt };
	} catch {
		return { status: 'unavailable', receipt: unavailable('supabase.clients.name', now) };
	}
}

/**
 * An uncancellable control read keeps its admission until it settles. Same-store
 * callers share it; distinct stores are capped. Two genuinely hung stores can
 * therefore remain unavailable until their service work settles or recovers.
 */
export async function readBoundedControlState(operator: StoreContextControlReader, clientId: string, now: () => Date = () => new Date(), timeoutMs = PROTECTED_READ_TIMEOUT_MS): Promise<ControlRead> {
	let byClient = controlReads.get(operator);
	if (!byClient) {
		byClient = new Map();
		controlReads.set(operator, byClient);
	}
	let work = byClient.get(clientId);
	if (!work) {
		if (activeControlReads >= MAX_CONTROL_READS_PER_INSTANCE || activeControlClients.has(clientId)) {
			return { status: 'unavailable', receipt: unavailable('operator.readControlState', now) };
		}
		activeControlReads += 1;
		activeControlClients.add(clientId);
		work = Promise.resolve()
			.then(() => operator.readControlState(clientId))
			.then(
				(value): ControlRead => ({ status: 'value', value, receipt: { source: 'operator.readControlState', retrievedAt: timestamp(now) } }),
				(): ControlRead => ({ status: 'unavailable', receipt: unavailable('operator.readControlState', now) })
			);
		byClient.set(clientId, work);
		void work.then(() => {
			activeControlReads -= 1;
			activeControlClients.delete(clientId);
			byClient?.delete(clientId);
		});
	}
	const result = await readWithinDeadline(() => work!, { timeoutMs, alreadyAdmitted: true });
	return result === READ_DEADLINE_EXPIRED ? { status: 'unavailable', receipt: unavailable('operator.readControlState', now) } : result;
}

function failedControlReceipt(receipt: StoreContextReadReceipt): StoreContextReadReceipt {
	return receipt.retrievedAt === null ? receipt : { ...receipt, retrievedAt: null, attemptedAt: receipt.retrievedAt };
}
function controlsFrom(read: ControlRead, clientId: string): StoreControlsContext {
	if (read.status === 'unavailable') return { status: 'unavailable', source: read.receipt };
	const state = read.value;
	if (!state || typeof state !== 'object' || Array.isArray(state)) return { status: 'unavailable', source: failedControlReceipt(read.receipt) };
	const record = state as Record<string, unknown>;
	const program = ControlHoldSchema.safeParse(record.program);
	if (!program.success || !record.zones || typeof record.zones !== 'object' || Array.isArray(record.zones)) {
		return { status: 'unavailable', source: failedControlReceipt(read.receipt) };
	}
	const zones: Record<string, ReturnType<typeof ControlHoldSchema.parse>> = Object.create(null);
	for (const [zoneId, hold] of Object.entries(record.zones)) {
		const parsed = ControlHoldSchema.safeParse(hold);
		if (!parsed.success) return { status: 'unavailable', source: failedControlReceipt(read.receipt) };
		zones[zoneId] = parsed.data;
	}
	if (record.pointer === null) return { status: 'empty', source: read.receipt };
	const pointer = PointerSchema.safeParse(record.pointer);
	if (!pointer.success || pointer.data.clientId !== clientId) return { status: 'unavailable', source: failedControlReceipt(read.receipt) };
	return {
		status: 'available', source: read.receipt,
		pointer: pointer.data,
		program: program.data, zones
	};
}

async function withSectionInventory(
	controls: StoreControlsContext,
	readInventory: StoreContextDependencies['readSectionInventory'],
	timeoutMs: number
): Promise<StoreControlsContext> {
	if (controls.status !== 'available' || !readInventory) return controls;
	const sectionInventory = await readBoundedSectionInventory(controls.pointer, controls.zones, readInventory, timeoutMs);
	return { ...controls, sectionInventory };
}

/**
 * The published-table operation includes R2 and the subsequent KV read. It is
 * not cancellable from here, so the per-client admission remains occupied
 * until that whole operation settles, even after a caller's deadline expires.
 */
async function readBoundedSectionInventory(
	pointer: ReturnType<typeof PointerSchema.parse>,
	explicitHolds: Record<string, ReturnType<typeof ControlHoldSchema.parse>>,
	readInventory: NonNullable<StoreContextDependencies['readSectionInventory']>,
	timeoutMs: number
): Promise<SectionInventoryRead> {
	if (
		activeSectionInventoryReads >= MAX_SECTION_INVENTORY_READS_PER_INSTANCE
		|| activeSectionInventoryClients.has(pointer.clientId)
	) return { status: 'unavailable' };
	activeSectionInventoryReads += 1;
	activeSectionInventoryClients.add(pointer.clientId);
	const work = Promise.resolve()
		.then(() => readInventory(pointer, explicitHolds))
		.then(
			(zones): SectionInventoryRead => zones === null ? { status: 'unavailable' } : { status: 'available', zones },
			(): SectionInventoryRead => ({ status: 'unavailable' })
		);
	void work.then(() => {
		activeSectionInventoryReads -= 1;
		activeSectionInventoryClients.delete(pointer.clientId);
	});
	const result = await readWithinDeadline(() => work, { timeoutMs, alreadyAdmitted: true });
	return result === READ_DEADLINE_EXPIRED ? { status: 'unavailable' } : result;
}

/** Protected, read-only prerequisite for a future store home. It deliberately does not infer UI attention or storefront effect. */
export async function handleStoreContext(
	request: Request,
	clientId: string,
	supabase: StoreContextSupabase | undefined,
	operator: StoreContextControlReader | undefined,
	dependencies: StoreContextDependencies = {}
): Promise<Response> {
	if (request.method !== 'GET') return refusal(405, 'method_not_allowed');
	if (!isValidClientId(clientId)) return refusal(400, 'invalid_store');
	if (!supabase) return refusal(401, 'sign_in_required');
	if (!operator) return refusal(503, 'control_service_unavailable');
	const authoritySource = dependencies.resolveAuthority ?? resolveOperatorAuthority;
	const now = dependencies.now ?? (() => new Date());
	const timeoutMs = dependencies.controlReadTimeoutMs ?? PROTECTED_READ_TIMEOUT_MS;
	const resolveAuthority = async (): Promise<AuthorityResult> => {
		try {
			const result = await readWithinDeadline(() => authoritySource(supabase, clientId, { timeoutMs }), { timeoutMs });
			return result === READ_DEADLINE_EXPIRED ? { ok: false, code: 'unavailable', reason: 'Authority could not be verified.' } : result;
		}
		catch { return { ok: false, code: 'unavailable', reason: 'Authority could not be verified.' }; }
	};
	const firstAuthority = await resolveAuthority();
	if (!firstAuthority.ok) return authorityResponse(firstAuthority);
	const [nameRead, controlRead] = await Promise.all([
		readStoreName(supabase, clientId, now, timeoutMs),
		readBoundedControlState(operator, clientId, now, timeoutMs)
	]);
	if (nameRead.status === 'unavailable') return refusal(503, 'store_unavailable');
	if (nameRead.status === 'missing') return refusal(403, 'store_access_denied');
	const controls = await withSectionInventory(controlsFrom(controlRead, clientId), dependencies.readSectionInventory, timeoutMs);
	const finalAuthority = await resolveAuthority();
	if (!finalAuthority.ok) return authorityResponse(finalAuthority);
	if (
		finalAuthority.authority.clientId !== firstAuthority.authority.clientId ||
		finalAuthority.authority.userId !== firstAuthority.authority.userId ||
		finalAuthority.authority.sessionId !== firstAuthority.authority.sessionId ||
		finalAuthority.authority.role !== firstAuthority.authority.role
	) return refusal(403, 'store_access_denied');
	const body: StoreContext = {
		store: { clientId, name: nameRead.name, role: finalAuthority.authority.role },
		storeRead: nameRead.receipt,
		controls,
		storefrontObservation: { status: 'not_observed' }
	};
	return Response.json(body, { headers: CACHE_HEADERS });
}
