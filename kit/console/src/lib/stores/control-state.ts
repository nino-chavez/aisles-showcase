import type { StoreContext } from '$lib/server/store-context';
import { PointerSchema } from 'aisles-core/drafts';
import { ControlHoldSchema } from 'aisles-core/operator-control';

/** Browser-side guard for existing Core result/state contracts. Core intentionally exports no result schema. */
export function validControlState(value: unknown, clientId: string): boolean {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const state = value as Record<string, unknown>;
	if (!ControlHoldSchema.safeParse(state.program).success) return false;
	if (!state.zones || typeof state.zones !== 'object' || Array.isArray(state.zones)) return false;
	for (const hold of Object.values(state.zones as Record<string, unknown>)) {
		if (!ControlHoldSchema.safeParse(hold).success) return false;
	}
	if (state.pointer === null) return true;
	const pointer = PointerSchema.safeParse(state.pointer);
	return pointer.success && pointer.data.clientId === clientId;
}

export function acceptedControlResult(value: unknown, clientId: string): boolean {
	return !!value && typeof value === 'object' && (value as { ok?: unknown }).ok === true
		&& validControlState((value as { state?: unknown }).state, clientId)
		&& ((value as { state: { pointer: { program: string } | null } }).state.pointer?.program ?? 'off') === 'off';
}

/** Validates the existing protected context response enough to bind it to this store. */
export function protectedContext(value: unknown, clientId: string): { program: 'on' | 'off' | null; context: StoreContext } | null {
	if (!value || typeof value !== 'object') return null;
	const body = value as Partial<StoreContext>;
	if (typeof body.store?.name !== 'string' || !['operator', 'merchant', 'principal'].includes(body.store.role) || typeof body.storeRead?.source !== 'string' || body.storefrontObservation?.status !== 'not_observed') return null;
	if (body.store?.clientId !== clientId || !body.controls || typeof body.controls !== 'object') return null;
	const controls = body.controls as Record<string, unknown>;
	if (controls.status === 'unavailable') return null;
	if (!controls.source || typeof controls.source !== 'object' || typeof (controls.source as { retrievedAt?: unknown }).retrievedAt !== 'string') return null;
	if (controls.status === 'empty') return { program: null, context: body as StoreContext };
	if (controls.status !== 'available' || !validControlState({ pointer: controls.pointer, program: controls.program, zones: controls.zones }, clientId)) return null;
	const pointer = controls.pointer as { program: 'on' | 'off' };
	return { program: pointer.program, context: body as StoreContext };
}
