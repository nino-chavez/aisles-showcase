import { afterEach, describe, expect, it, vi } from 'vitest';
import { kibbleBrandConfig } from 'aisles-core/reference/kibble';

import { handleConfigurationProposals } from './configuration-proposals.js';

const url = 'https://console.test/stores/proposal-store/configuration-proposals';
const id = '91000000-0000-4000-8000-000000000001';
const userId = '91000000-0000-4000-8000-000000000002';
const sessionId = '91000000-0000-4000-8000-000000000003';
const command = {
	action: 'save', requestId: 'save', expectedProposalId: null, expectedRevision: 0, expectedImportId: id,
	edits: [{ target: { kind: 'signal', id: 'customer_status', field: 'meaning' }, text: 'The customer status known at request time.' }]
};
const detail = {
	proposal_id: id, revision: 1, client_id: 'proposal-store', base_import_id: id,
	base_config_version: 'v1', proposed_config_version: `v1-proposal-${id}-r1`, digest: 'a'.repeat(64),
	saved_at: '2026-10-06T00:00:00.000Z', status: 'saved_not_live', replay_required: false,
	impact: 'unmeasured', current: true, stale_reason: null, edits: command.edits,
	proposed_config: { ...structuredClone(kibbleBrandConfig), clientId: 'proposal-store', configVersion: `v1-proposal-${id}-r1` }
};
const summary = Object.fromEntries(Object.entries(detail).filter(([key]) => key !== 'edits' && key !== 'proposed_config'));

function post(body: unknown, extraHeaders: Record<string, string> = {}) {
	return new Request(url, { method: 'POST', headers: { origin: 'https://console.test', 'content-type': 'application/json', ...extraHeaders }, body: JSON.stringify(body) });
}

function fake(proposalData: unknown, proposalError: { message: string } | null = null) {
	const rpc = vi.fn(async (name: string) => name === 'operator_control_authority'
		? { data: [{ client_id: 'proposal-store', user_id: userId, session_id: sessionId, role: 'operator' }], error: null }
		: { data: proposalData, error: proposalError });
	const auth = { getClaims: vi.fn(async () => ({ data: { claims: { sub: userId, session_id: sessionId } }, error: null })) };
	return { rpc, client: { rpc, auth } as never };
}

afterEach(() => vi.useRealTimers());

describe('configuration proposal HTTP boundary', () => {
	it('derives the store and accepts exact underscore signal IDs without sending caller identity', async () => {
		const fixture = fake([detail]);
		expect((await handleConfigurationProposals(post(command), 'proposal-store', fixture.client)).status).toBe(200);
		expect(fixture.rpc).toHaveBeenCalledWith('save_configuration_proposal', {
			p_client_id: 'proposal-store', p_request_id: 'save', p_expected_proposal_id: null,
			p_expected_revision: 0, p_expected_import_id: id, p_edits: command.edits
		});
	});

	it('uses summary inventory, exact detail lookup, strict proposal IDs, and no-store responses', async () => {
		const list = fake([summary]);
		const listResponse = await handleConfigurationProposals(new Request(url), 'proposal-store', list.client);
		expect(listResponse.status).toBe(200);
		expect(listResponse.headers.get('cache-control')).toBe('no-store');
		expect(list.rpc).toHaveBeenCalledWith('list_configuration_proposals', { p_client_id: 'proposal-store' });

		const read = fake([detail]);
		expect((await handleConfigurationProposals(new Request(`${url}?proposalId=${id}`), 'proposal-store', read.client)).status).toBe(200);
		expect(read.rpc).toHaveBeenCalledWith('read_configuration_proposal', { p_client_id: 'proposal-store', p_proposal_id: id });
		const invalid = fake([detail]);
		expect((await handleConfigurationProposals(new Request(`${url}?proposalId=not-a-uuid`), 'proposal-store', invalid.client)).status).toBe(400);
		expect(invalid.rpc).not.toHaveBeenCalledWith('read_configuration_proposal', expect.anything());
	});

	it('refuses forged fields, wrong origin/media type, malformed targets and oversized bodies before save RPC', async () => {
		const requests = [
			post({ ...command, actor: 'forged' }),
			post({ ...command, edits: [{ ...command.edits[0], target: { ...command.edits[0].target, field: 'atLanding' } }] }),
			post({ ...command, edits: [{ ...command.edits[0], target: { ...command.edits[0].target, kind: null } }] }),
			post(command, { origin: 'https://elsewhere.test' }),
			post(command, { 'content-type': 'text/plain' }),
			post({ ...command, padding: 'x'.repeat(65_536) })
		];
		for (const request of requests) {
			const fixture = fake([]);
			expect((await handleConfigurationProposals(request, 'proposal-store', fixture.client)).status).not.toBe(200);
			expect(fixture.rpc).not.toHaveBeenCalledWith('save_configuration_proposal', expect.anything());
		}
	});

	it('treats null, wrong-store, wrong-config, bad-digest and unknown RPC payloads as unavailable', async () => {
		const bad = [
			null,
			undefined,
			[{ ...detail, client_id: 'other-store' }],
			[{ ...detail, proposed_config: { ...detail.proposed_config, clientId: 'other-store' } }],
			[{ ...detail, digest: 'not-a-digest' }],
			[{ ...detail, revision: 5 }],
			[{ ...detail, base_import_id: userId }],
			[{ ...detail, proposed_config: { clientId: 'proposal-store', configVersion: detail.proposed_config_version } }],
			[{ ...detail, unknown: true }]
		];
		for (const payload of bad) expect((await handleConfigurationProposals(post(command), 'proposal-store', fake(payload).client)).status).toBe(503);
	});

	it('bounds a stalled body even when its cancellation never settles, then releases admission when it does', async () => {
		vi.useFakeTimers();
		const fixture = fake([detail]); let release!: () => void;
		const cancellation = new Promise<void>(resolve => { release = resolve; });
		const stream = new ReadableStream({ cancel: () => cancellation });
		const request = new Request(post(command), { body: stream, duplex: 'half' } as RequestInit);
		const pending = handleConfigurationProposals(request, 'proposal-store', fixture.client);
		try {
			await vi.advanceTimersByTimeAsync(5100);
			expect((await pending).status).toBe(408);
			expect(fixture.rpc).not.toHaveBeenCalledWith('save_configuration_proposal', expect.anything());
		} finally { release(); await vi.runAllTimersAsync(); }
	});

	it('rejects oversized detail and list results instead of returning an unbounded success', async () => {
		const hugeDetail = { ...detail, proposed_config: { ...detail.proposed_config, padding: 'x'.repeat(100_000) } };
		expect((await handleConfigurationProposals(new Request(`${url}?proposalId=${id}`), 'proposal-store', fake([hugeDetail]).client)).status).toBe(503);
		const hugeRows = Array.from({ length: 100 }, (_, index) => ({ ...summary, proposal_id: `${String(index).padStart(8, '0')}-0000-4000-8000-000000000001`, proposed_config_version: 'v'.repeat(2_000) }));
		expect((await handleConfigurationProposals(new Request(url), 'proposal-store', fake(hugeRows).client)).status).toBe(503);
	});

	it('maps authority, stale and invalid refusals while never treating an empty result as success', async () => {
		for (const [message, status] of [
			['configuration authority required', 403],
			['configuration proposal imported head is stale', 409],
			['invalid configuration edit', 422]
		] as const) expect((await handleConfigurationProposals(post(command), 'proposal-store', fake(null, { message }).client)).status).toBe(status);
		expect((await handleConfigurationProposals(post(command), 'proposal-store', fake([]).client)).status).toBe(503);
	});
});
