import { describe, expect, it, vi } from 'vitest';

import { handleAuthentication } from './hooks.server';
import { safeReturnPath } from '$lib/server/auth';
import { handleOperatorControls } from '$lib/server/operator-controls';

function event(path: string) {
	return {
		url: new URL(path, 'https://console.example.test'),
		request: new Request(new URL(path, 'https://console.example.test')),
		params: { clientId: /^\/(?:api\/)?stores\/([^/]+)/.exec(path)?.[1] },
		setHeaders: vi.fn(),
		cookies: { getAll: () => [], set: vi.fn() },
		locals: {},
		platform: undefined as { env: Record<string, unknown> } | undefined
	};
}

const settings = { url: 'https://project.supabase.co', publishableKey: 'public-key' };

async function run(path: string, client: unknown, configured = true, resolve = vi.fn(async () => new Response('ok'))) {
	const request = event(path);
	const response = await handleAuthentication(
		{ event: request, resolve } as never,
		configured ? settings : null,
		() => client as never
	);
	return { request, resolve, response };
}

describe('console authentication', () => {
	it('bounds a hung current-claims read before it can start routing', async () => {
		vi.useFakeTimers();
		try {
			const client = { auth: { getClaims: vi.fn(() => new Promise<{ data?: { claims?: unknown } | null; error?: unknown }>(() => {})) } };
			const pending = run('/drafts/review', client);
			const rejected = expect(pending).rejects.toMatchObject({ status: 503 });
			await vi.advanceTimersByTimeAsync(5_000);
			await rejected;
		} finally { vi.useRealTimers(); }
	});

	it('bounds a hung membership read before it can route with stale membership', async () => {
		vi.useFakeTimers();
		try {
			const client = {
				auth: { getClaims: vi.fn().mockResolvedValue({ data: { claims: { sub: 'user-1' } }, error: null }) },
				from: vi.fn(() => ({ select: vi.fn(() => ({ eq: vi.fn(() => new Promise<{ data?: unknown[] }>(() => {})) })) }))
			};
			const pending = run('/drafts/review', client);
			const rejected = expect(pending).rejects.toMatchObject({ status: 503 });
			await vi.advanceTimersByTimeAsync(5_000);
			await rejected;
		} finally { vi.useRealTimers(); }
	});
	it('redirects a signed-out guarded route to its same-origin path', async () => {
		const client = { auth: { getClaims: vi.fn().mockResolvedValue({ data: { claims: null }, error: null }) } };
		await expect(run('/drafts/review', client)).rejects.toMatchObject({ status: 303, location: '/login?next=%2Fdrafts%2Freview' });
	});

	it('never accepts an off-site return target', () => {
		expect(safeReturnPath('https://attacker.example/return')).toBe('/');
		expect(safeReturnPath('//attacker.example/return')).toBe('/');
		expect(safeReturnPath('/drafts/review')).toBe('/drafts/review');
		// Browsers read a backslash as a slash and drop tabs and newlines, so each of these would reach another site.
		for (const trick of ['/\\attacker.example', '/\t/attacker.example', '/\n/attacker.example', '/%09/attacker.example'.replace('%09', '\t')]) {
			expect(safeReturnPath(trick)).toBe('/');
		}
		expect(safeReturnPath('/drafts/review?state=deciding#zone')).toBe('/drafts/review?state=deciding#zone');
	});

	it('guards a route whose path ends in a file extension', async () => {
		const client = { auth: { getClaims: vi.fn().mockResolvedValue({ data: { claims: null }, error: null }) } };
		await expect(run('/drafts/review.json', client)).rejects.toMatchObject({ status: 303 });
	});

	it('uses getClaims rather than a session-shaped user as identity', async () => {
		const client = {
			auth: {
				getSession: vi.fn().mockResolvedValue({ data: { session: { user: { id: 'not-verified' } } } }),
				getClaims: vi.fn().mockResolvedValue({ data: { claims: null }, error: null })
			}
		};
		await expect(run('/drafts/review', client)).rejects.toMatchObject({ status: 303 });
		expect(client.auth.getClaims).toHaveBeenCalledOnce();
		expect(client.auth.getSession).not.toHaveBeenCalled();
	});

	it('returns 503 when settings are absent but keeps login renderable', async () => {
		await expect(run('/drafts/review', {}, false)).rejects.toMatchObject({ status: 503 });
		const login = await run('/login', {}, false);
		expect(login.resolve).toHaveBeenCalledOnce();
	});

	it('sets console framing to none and permits only same-origin snapshot framing', async () => {
		const client = { auth: { getClaims: vi.fn().mockResolvedValue({ data: { claims: null }, error: null }) } };
		const consolePage = await run('/login', client);
		expect(consolePage.response.headers.get('Content-Security-Policy')).toBe("frame-ancestors 'none'");
		const signedIn = currentStoreClient();
		const snapshot = await run('/stores/kibble-and-co/preview/v1/pages/home.html', signedIn);
		expect(snapshot.response.headers.get('Content-Security-Policy')).toBe("frame-ancestors 'self'");
	});

	it('puts the caller memberships from the request client in locals', async () => {
		const client = {
			auth: { getClaims: vi.fn().mockResolvedValue({ data: { claims: { sub: 'user-1' } }, error: null }) },
			from: vi.fn(() => ({ select: vi.fn(() => ({ eq: vi.fn(async (column: string, value: string) => {
				expect([column, value]).toEqual(['user_id', 'user-1']);
				return { data: [
					{ client_id: 'client-a', role: 'operator' },
					{ client_id: 'client-b', role: 'merchant' }
				] };
			}) })) }))
		};
		const result = await run('/drafts/review', client);
		expect((result.request.locals as App.Locals).memberships).toEqual([
			{ clientId: 'client-a', role: 'operator' },
			{ clientId: 'client-b', role: 'merchant' }
		]);
		expect(client.from).toHaveBeenCalledWith('memberships');
	});
	it('treats a membership query error as unavailable instead of an empty store list', async () => {
		const client = {
			auth: { getClaims: vi.fn().mockResolvedValue({ data: { claims: { sub: 'user-1' } }, error: null }) },
			from: vi.fn(() => ({ select: vi.fn(() => ({ eq: vi.fn(async () => ({ data: null, error: { message: 'unavailable' } })) })) }))
		};
		await expect(run('/stores', client)).rejects.toMatchObject({ status: 503 });
	});
});

const currentUser = '10000000-0000-4000-8000-000000000001';
const currentSession = '20000000-0000-4000-8000-000000000001';
function currentStoreClient(role = 'operator', rows: unknown = [{ client_id: 'kibble-and-co', user_id: currentUser, session_id: currentSession, role }]) {
 return {
  auth: { getClaims: vi.fn().mockResolvedValue({ data: { claims: { sub: currentUser, session_id: currentSession } }, error: null }) },
  from: vi.fn(() => ({ select: vi.fn(() => ({ eq: vi.fn(async () => ({ data: [{ client_id: 'kibble-and-co', role: 'merchant' }] })) })) })),
  rpc: vi.fn().mockResolvedValue({ data: rows, error: null })
 };
}
describe('current authority on protected store routes', () => {
	it.each(['rpc_error', 'invalid_response', 'invalid_identity', 'claims_changed'])('does not journal an uncertain or unverified authority result: %s', async kind => {
		const client = currentStoreClient();
		if (kind === 'rpc_error') client.rpc.mockResolvedValue({ data: null, error: { message: 'unavailable' } } as never);
		if (kind === 'invalid_response') client.rpc.mockResolvedValue({ data: null, error: null } as never);
		if (kind === 'invalid_identity') client.rpc.mockResolvedValue({ data: [{ client_id: 'other-store', user_id: currentUser, session_id: currentSession, role: 'operator' }], error: null });
		if (kind === 'claims_changed') client.auth.getClaims.mockResolvedValueOnce({ data: { claims: { sub: currentUser, session_id: currentSession } }, error: null }).mockResolvedValue({ data: { claims: null }, error: null } as never);
		const request = event('/stores/kibble-and-co/controls');
		request.request = new Request(request.url, { method: 'POST', headers: { origin: request.url.origin }, body: '{}' });
		const writer = { record: vi.fn(async () => ({ ok: true as const })) };
		const resolve = vi.fn();
		await expect(handleAuthentication({ event: request, resolve } as never, settings, () => client as never, vi.fn(() => writer))).rejects.toMatchObject({ status: kind === 'claims_changed' ? 401 : 503 });
		expect(writer.record).not.toHaveBeenCalled();
		expect(resolve).not.toHaveBeenCalled();
	});
	it('does not journal a timed-out authority check as a definitive refusal', async () => {
		vi.useFakeTimers();
		try {
			const client = currentStoreClient();
			client.rpc.mockImplementation(() => new Promise(() => {}) as never);
			const request = event('/stores/kibble-and-co/controls');
			request.request = new Request(request.url, { method: 'POST', headers: { origin: request.url.origin }, body: '{}' });
			const writer = { record: vi.fn(async () => ({ ok: true as const })) };
			const resolve = vi.fn();
			const assertion = expect(handleAuthentication({ event: request, resolve } as never, settings, () => client as never, vi.fn(() => writer))).rejects.toMatchObject({ status: 503 });
			await vi.advanceTimersByTimeAsync(5001);
			await assertion;
			expect(writer.record).not.toHaveBeenCalled();
			expect(resolve).not.toHaveBeenCalled();
		} finally { vi.useRealTimers(); }
	});
	it.each(['other-store', 'kibble-and-co'])('keeps a cross-store or withdrawn controls request private while journaling its verified refusal for %s', async clientId => {
		const client = currentStoreClient('operator', []);
		const request = event(`/stores/${clientId}/controls`);
		request.request = new Request(request.url, { method: 'POST', headers: { origin: request.url.origin, 'content-type': 'application/json' }, body: '{}' });
		request.platform = { env: { REFUSAL_AUDIT_SERVER_SECRET: 'synthetic-server-only-secret' } };
		const writer = { record: vi.fn(async () => ({ ok: true as const })) };
		const response = await handleAuthentication({ event: request, resolve: vi.fn() } as never, settings, () => client as never, vi.fn(() => writer));
		expect(response.status).toBe(403);
		expect(response.headers.get('X-Aisles-Refusal-Event')).toMatch(/^[0-9a-f-]{36}$/);
		expect(await response.json()).toEqual({ok:false,reason:'store_access_denied'});
		expect(writer.record).toHaveBeenCalledWith(expect.objectContaining({
			attemptedClientId: clientId, activityClientId: null, action: 'controls_request', reason: 'store_authority_refused', userId: currentUser, sessionId: currentSession
		}));
	});
	it('does not disguise an unaudited authenticated controls refusal as a completed journal event', async () => {
		const client = currentStoreClient('operator', []);
		const request = event('/stores/other-store/controls');
		request.request = new Request(request.url, { method: 'POST', headers: { origin: request.url.origin, 'content-type': 'application/json' }, body: '{}' });
		request.platform = { env: { REFUSAL_AUDIT_SERVER_SECRET: 'synthetic-server-only-secret' } };
		const writer = { record: vi.fn(async () => ({ ok: false as const })) };
		const response = await handleAuthentication({ event: request, resolve: vi.fn() } as never, settings, () => client as never, vi.fn(() => writer));
		expect(response.status).toBe(503);
		expect(response.headers.has('X-Aisles-Refusal-Event')).toBe(false);
		expect(writer.record).toHaveBeenCalledTimes(2);
	});
 it.each(['/stores/kibble-and-co/preview', '/stores/kibble-and-co/preview/v1/pages/home.html', '/stores/kibble-and-co/reports', '/stores/kibble-and-co/sessions', '/api/stores/kibble-and-co/rendered-validation/job'])('rejects removed session or authority before resolving %s', async path => {
  const next = vi.fn(async () => new Response('protected bytes'));
  await expect(run(path, currentStoreClient('merchant', []), true, next)).rejects.toMatchObject({ status: 403 });
  expect(next).not.toHaveBeenCalled();
 });
 it('uses the current role rather than a stale membership role', async () => {
  const client = currentStoreClient('operator');
  const result = await run('/stores/kibble-and-co/preview', client);
  expect((result.request.locals as App.Locals).memberships).toEqual([{ clientId: 'kibble-and-co', role: 'operator' }]);
  expect(client.rpc).toHaveBeenCalledWith('operator_control_authority', { p_client_id: 'kibble-and-co' });
  expect(result.response.headers.get('cache-control')).toBe('no-store');
 });
 it('discards a resolved read if authority changes while it was loading', async () => {
  const client = currentStoreClient();
  client.rpc.mockResolvedValueOnce({ data: [{ client_id: 'kibble-and-co', user_id: currentUser, session_id: currentSession, role: 'operator' }], error: null });
  client.rpc.mockResolvedValueOnce({ data: [], error: null });
  await expect(run('/stores/kibble-and-co/preview', client)).rejects.toMatchObject({ status: 403 });
 });
 it('discards content resolved under a role that changed', async () => {
  const client = currentStoreClient();
  client.rpc.mockResolvedValueOnce({ data: [{ client_id: 'kibble-and-co', user_id: currentUser, session_id: currentSession, role: 'operator' }], error: null });
  client.rpc.mockResolvedValueOnce({ data: [{ client_id: 'kibble-and-co', user_id: currentUser, session_id: currentSession, role: 'merchant' }], error: null });
  await expect(run('/stores/kibble-and-co/sessions', client)).rejects.toMatchObject({ status: 403 });
 });
 it('does not turn authority service failure into permission', async () => {
  const client = currentStoreClient();
  client.rpc.mockResolvedValue({ data: null, error: { message: 'unavailable' } });
  const next = vi.fn(async () => new Response('protected bytes'));
  await expect(run('/stores/kibble-and-co/preview', client, true, next)).rejects.toMatchObject({ status: 503 });
  expect(next).not.toHaveBeenCalled();
 });
 it('cancels prepared protected bytes when final authority never settles', async () => {
  vi.useFakeTimers();
  try {
   const client = currentStoreClient();
   client.rpc.mockResolvedValueOnce({ data: [{ client_id: 'kibble-and-co', user_id: currentUser, session_id: currentSession, role: 'operator' }], error: null });
   client.rpc.mockImplementationOnce(() => new Promise(() => {}));
   const cancel = vi.fn();
   const next = vi.fn(async () => new Response(new ReadableStream({ cancel })));
   const pending = run('/stores/kibble-and-co/preview', client, true, next);
   const rejected = expect(pending).rejects.toMatchObject({ status: 503 });
   await vi.advanceTimersByTimeAsync(5_000);
   await rejected;
   expect(cancel).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
 });
});


it('withholds the actual controls GET response when authority is revoked during its read', async () => {
 const client = currentStoreClient();
 const operator = { control: vi.fn(), readPublicationRecovery: vi.fn(), readControlState: vi.fn(async () => {
  client.rpc.mockResolvedValue({ data: [], error: null });
  return { pointer: null, program: { state: 'clear' as const }, zones: {} };
 }) };
 const resolve = vi.fn(async () => handleOperatorControls(new Request('https://console.example.test/stores/kibble-and-co/controls'), 'kibble-and-co', client as never, operator));
 await expect(run('/stores/kibble-and-co/controls', client, true, resolve)).rejects.toMatchObject({ status: 403 });
 expect(operator.readControlState).toHaveBeenCalledOnce();
 expect(client.rpc).toHaveBeenCalledTimes(3);
});
