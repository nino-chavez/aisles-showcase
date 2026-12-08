import { describe, expect, it, vi } from 'vitest';
import { handleWorkflowInventory } from './workflow-inventory';

const user = '71000000-0000-4000-8000-000000000001';
const session = '71000000-0000-4000-8000-000000000002';
const inventory = { importId: '71000000-0000-4000-8000-000000000003', config: { signals: [{ id: 'search', meaning: 'Search intent' }], intentStates: [{ id: 'ready', label: 'Ready', meaning: null, testSentence: 'Ready to buy.' }] }, sections: [{ pageType: 'home', zoneId: 'hero', freedom: 'narrow', maxFreedom: 'narrow', candidates: ['hero-a'] }], copyCandidates: [{ variant: { id: 'copy-1', clientId: 'store-a', slot: { pageType: 'home', zoneId: 'hero', slotId: 'heading' }, locale: 'en', text: 'Hello', tags: [], dependsOn: [] } }] };
function client(data: unknown = [{ inventory }], error: unknown = null) { return { auth: { getClaims: vi.fn(async () => ({ data: { claims: { sub: user, session_id: session } }, error: null })) }, rpc: vi.fn(async (name: string) => name === 'operator_control_authority' ? ({ data: [{ client_id: 'store-a', user_id: user, session_id: session, role: 'operator' }], error: null }) : ({ data, error })) } as never; }

describe('workflow inventory reader', () => {
	it('returns only a validated same-store selector inventory', async () => {
		const response = await handleWorkflowInventory(new Request('https://console.test/stores/store-a/workflow-inventory'), 'store-a', client());
		expect(response.status).toBe(200); expect(await response.json()).toEqual({ ok: true, inventory });
	});
	it('does not turn a malformed, foreign, refused, or revoked read into selector data', async () => {
		for (const source of [client([{ inventory: { ...inventory, sections: [{ ...inventory.sections[0], maxFreedom: 'unbounded' }], copyCandidates: [{ variant: { ...inventory.copyCandidates[0].variant, clientId: 'other' } }] } }]), client(null, { code: '42501' })]) {
			expect((await handleWorkflowInventory(new Request('https://console.test'), 'store-a', source)).status).not.toBe(200);
		}
	});
});
