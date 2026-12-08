// Local synthetic transport only. This fixture exercises the real Console
// handlers, SQL functions, Core entrypoint, Durable Object, R2, KV, and public
// table route; it is not production Supabase authentication or a deploy entry.
import postgres from 'postgres';

import { handleOperatorControls } from '../../src/lib/server/operator-controls';
import { handlePublicationReview } from '../../src/lib/server/publication-review';
import { publicationStore } from '../../src/lib/server/publication-store';
import { PublicationReviewSchema } from 'aisles-core';
import { signEdgeRequest } from '../../node_modules/aisles-core/src/edge/auth.js';
import type { EdgeServices } from '../../node_modules/aisles-core/src/edge/routes.js';
import { OperatorEntrypoint, PointerObject, createEdgeWorker } from '../../node_modules/aisles-core/src/edge/worker.js';
import { DurableObjectPointerStore } from '../../node_modules/aisles-core/src/pointer/durable-object-pointer-store.js';
import { readExactPublishedTable } from '../../node_modules/aisles-core/src/publication/published-table.js';

export { OperatorEntrypoint, PointerObject };

type FixtureEnv = Cloudflare.Env & {
	AUTH_HYPERDRIVE: Hyperdrive;
	PUBLICATION_HYPERDRIVE: Hyperdrive;
	OPERATOR: {
		control(context: unknown, command: unknown): Promise<unknown>;
		readControlState(clientId: string): Promise<unknown>;
	};
	PUBLIC_CLIENT_ID: string;
	PUBLIC_KEY_ID: string;
	PUBLIC_KEY_SECRET: string;
};

type Input = {
	action: 'seed' | 'review' | 'control' | 'inspect' | 'publicTable';
	clientId: string;
	userId?: string;
	sessionId?: string;
	payload?: unknown;
	key?: string;
	bytesBase64?: string;
	publicationIds?: string[];
	tableVersion?: string;
	loseReply?: boolean;
};

function decode(value: string): Uint8Array {
	const binary = atob(value);
	return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function syntheticAuth(env: FixtureEnv, userId: string, sessionId: string) {
	return {
		auth: {
			// Synthetic signed-claim inputs for local transport only. SQL remains
			// authoritative through authenticated-role operator_control_authority.
			getClaims: async () => ({ data: { claims: { sub: userId, session_id: sessionId } }, error: null }),
		},
		rpc: async (name: string, args: Record<string, unknown>) => {
			if (name !== 'operator_control_authority') return { data: null, error: new Error('unsupported synthetic RPC') };
			const sql = postgres(env.AUTH_HYPERDRIVE.connectionString, { max: 1, fetch_types: false, prepare: true, connect_timeout: 2 });
			try {
				const data = await sql.begin(async (tx) => {
					await tx`set local role authenticated`;
					await tx`select set_config('request.jwt.claims',${JSON.stringify({ sub: userId, session_id: sessionId, role: 'authenticated' })},true)`;
					return tx`select * from public.operator_control_authority(${args.p_client_id as string})`;
				});
				return { data: Array.from(data), error: null };
			} catch (error) {
				return { data: null, error };
			} finally {
				await sql.end({ timeout: 1 });
			}
		},
	};
}

const publicWorker = createEdgeWorker((env) => {
	const fixture = env as FixtureEnv;
	const pointers = new DurableObjectPointerStore(fixture.POINTER);
	return {
		lookupKey: (keyId: string) => keyId === fixture.PUBLIC_KEY_ID
			? { clientId: fixture.PUBLIC_CLIENT_ID, secret: fixture.PUBLIC_KEY_SECRET }
			: undefined,
		pointers,
		layoutTable: async (clientId: string, tableVersion: string) => {
			const pointer = await fixture.POINTER.getByName(clientId).read();
			if (pointer?.tableVersion !== tableVersion || !pointer.publication) return null;
			const exact = await readExactPublishedTable(fixture.EDGE_R2, fixture.EDGE_KV, {
				clientId,
				tableVersion,
				rawSourceSha256: pointer.publication.rawSourceSha256,
			});
			return exact.ok ? exact.table : null;
		},
	} as EdgeServices;
});

function consoleRequest(path: string, payload: unknown): Request {
	return new Request(`https://console.example${path}`, {
		method: 'POST',
		headers: { origin: 'https://console.example', 'content-type': 'application/json' },
		body: JSON.stringify(payload),
	});
}

export default {
	async fetch(request: Request, env: FixtureEnv): Promise<Response> {
		const input = await request.json<Input>();
		if (input.action === 'seed') {
			if (!input.key || !input.bytesBase64) return Response.json({ ok: false }, { status: 400 });
			await env.EDGE_R2.put(input.key, decode(input.bytesBase64));
			return Response.json({ ok: true });
		}
		if (input.action === 'review') {
			if (!input.userId || !input.sessionId) return Response.json({ ok: false }, { status: 400 });
			const auth = syntheticAuth(env, input.userId, input.sessionId);
			let diagnostic: unknown = null;
			const response = await handlePublicationReview(
				consoleRequest(`/stores/${input.clientId}/publication-review`, input.payload),
				{ supabase: auth } as never,
				env,
				input.clientId,
				(connection) => {
					const actual = publicationStore(connection);
					return { ...actual, recordReview: async (actor, intent) => {
						try { const saved = await actual.recordReview(actor, intent); const parsed = PublicationReviewSchema.safeParse(saved); diagnostic = parsed.success ? { storedReviewValid: true } : { issues: parsed.error.issues }; return saved; }
						catch (error) { diagnostic = { code: (error as { code?: string }).code, message: String(error) }; throw error; }
					} };
				},
			);
			if (!response.ok && diagnostic) return Response.json({ ...await response.json() as object, fixtureDiagnostic: diagnostic }, { status: response.status });
			return response;
		}
		if (input.action === 'control') {
			if (!input.userId || !input.sessionId) return Response.json({ ok: false }, { status: 400 });
			const auth = syntheticAuth(env, input.userId, input.sessionId);
			const operator = input.loseReply ? {
				readControlState: (clientId: string) => env.OPERATOR.readControlState(clientId),
				control: async (context: unknown, command: unknown) => {
					const result = await env.OPERATOR.control(context, command) as { ok?: unknown };
					if (result.ok === true) throw new Error('synthetic lost private RPC response');
					return result;
				},
			} : env.OPERATOR;
			return handleOperatorControls(
				consoleRequest(`/stores/${input.clientId}/controls`, input.payload),
				input.clientId,
				auth as never,
				operator as never,
			);
		}
		if (input.action === 'inspect') {
			const object = env.POINTER.getByName(input.clientId);
			const state = await object.readControlState();
			const receipts = await Promise.all((input.publicationIds ?? []).map((id) => object.readPublicationReceipt(id)));
			const history = await object.history(100);
			const tableVersion = input.tableVersion ?? state.pointer?.tableVersion;
			const published = tableVersion ? await env.EDGE_R2.get(`clients/${input.clientId}/tables/${tableVersion}.json`) : null;
			const bytesBase64 = published ? btoa(String.fromCharCode(...new Uint8Array(await published.arrayBuffer()))) : null;
			return Response.json({ state, receipts, history, bytesBase64 });
		}
		if (input.action === 'publicTable') {
			if (!input.tableVersion) return Response.json({ ok: false }, { status: 400 });
			const path = `/tables/${encodeURIComponent(input.tableVersion)}`;
			const signed = await signEdgeRequest({
				method: 'GET', path, created: Math.floor(Date.now() / 1_000), body: '',
				keyId: env.PUBLIC_KEY_ID, secret: env.PUBLIC_KEY_SECRET,
			});
			return publicWorker.fetch(new Request(`https://edge.example${path}`, { headers: signed }), env);
		}
		return new Response('unknown fixture action', { status: 400 });
	},
};
