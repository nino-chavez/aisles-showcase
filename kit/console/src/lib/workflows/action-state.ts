export type ActionState = 'ready' | 'pending' | 'accepted' | 'refused' | 'unknown';

/** A successful transport is not proof that the protected operation applied. */
export function resultState(response: Response, body: unknown): ActionState {
	if (response.ok && !!body && typeof body === 'object' && (body as { ok?: unknown }).ok === true) return 'accepted';
	// Terminal coordination can save the run status before the pointer transaction
	// completes. Preserve its request for exact replay rather than declaring refusal.
	if (body && typeof body === 'object' && ['current_authority_required', 'end_run_coordination_unavailable'].includes(String((body as { reason?: unknown }).reason))) return 'unknown';
	if (response.status >= 400 && response.status < 500 && body && typeof body === 'object' && (body as { ok?: unknown }).ok === false && typeof (body as { reason?: unknown }).reason === 'string') return 'refused';
	return 'unknown';
}

export function resultMessage(state: ActionState, reason?: unknown): string {
	const detail = typeof reason === 'string' && reason ? ` (${reason})` : '';
	if (state === 'accepted') return 'The service accepted this request. Re-read the current store state before treating it as complete.';
	if (state === 'refused') return `The service refused this request${detail}. Check the saved result before submitting another request.`;
	if (state === 'unknown') return 'No valid result was received. The request may have applied. Re-read current state before retrying this exact request.';
	return '';
}
