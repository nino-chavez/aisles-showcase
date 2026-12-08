import { z } from 'zod';
import { WorkerEntrypoint } from 'cloudflare:workers';

import { BrandConfigSchema, type BrandConfig } from '../contracts/brand-config.js';
import { decodeAssignmentSalt } from '../adapter/assignment.js';
import { ShopifyConnector } from '../connectors/shopify/index.js';
import { LayoutTableSchema, type LayoutTable } from '../contracts/layout-table-and-pointer.js';
import { CoreControlCommandSchema, OperatorControlContextSchema, PublicationControlCommandSchema } from '../contracts/operator-control.js';
import { ZoneTestRunReadRequestSchema } from '../contracts/zone-test-read.js';
import { ZoneTestStartRequestSchema } from '../contracts/zone-test-lifecycle.js';
import { calculateSampleSize } from './sample-calculation.js';
import { calculateZoneTestSample } from './zone-test-sample.js';
import { generateZoneTestResult, readStoredZoneTestResult } from './zone-test-result.js';
import { readProgramLaunchEvidence } from './program-launch-evidence.js';
import { sectionTestOptions } from './section-test-options.js';
import { currentMeasurementInput, readHistoricalRender, readLaunchReadiness, readProgramRunForConsole, readPublicationHistory } from './protected-readers.js';
import { generateProgramReport } from './program-report.js';
import { launchProgramAction } from './program-launch.js';
import { DurableObjectPointerStore } from '../pointer/durable-object-pointer-store.js';
import { jevProvider } from '../providers/jev-provider.js';
import { DurableObjectReplayGuard } from './workers/durable-object-replay-guard.js';
import { publishedTableKey } from './operator.js';
import { readExactPublishedTable } from '../publication/published-table.js';
import * as operator from './operator.js';
import { consumeMeasurementBatch, type MeasurementDatabase } from './event-consumer.js';
import { measurementDatabaseFromEnv } from './measurement-database.js';
import { reconcileOrders } from './order-reconcile.js';
import { pullWarehouseOrders } from './warehouse-feed.js';
import { ShopifyClientConnectorsSchema, WarehouseOrderClientsSchema } from './order-source.js';
import { handleEdgeRequest, type EdgeServices } from './routes.js';
import { createStateSigner } from './state-signer.js';

export { ReplayGuardObject } from './workers/replay-guard-object.js';
export { SessionStateObject } from './workers/session-state-object.js';
export { PointerObject } from './workers/pointer-object.js';
export { SpendCounterObject } from './workers/spend-counter-object.js';
export { CompileWorkflow, CompileEntrypoint } from './compile-workflow.js';

type ResolveEdgeServices = (env: Cloudflare.Env) => EdgeServices | undefined | Promise<EdgeServices | undefined>;
type ResolveMeasurementDatabase = (env: Cloudflare.Env) => MeasurementDatabase | Promise<MeasurementDatabase>;

export interface EdgeWorker {
  fetch(request: Request, env: Cloudflare.Env, ctx?: Pick<ExecutionContext, 'waitUntil'>): Promise<Response>;
  queue(batch: MessageBatch<unknown>, env: Cloudflare.Env): Promise<void>;
  scheduled(controller: ScheduledController, env: Cloudflare.Env, ctx: Pick<ExecutionContext, 'waitUntil'>): Promise<void>;
}

const EdgeClientKeysSchema = z.record(z.string().min(1), z.object({
  clientId: z.string().min(1),
  secret: z.string().min(1),
  kind: z.enum(['client', 'reference']).default('client'),
  dailyModelCalls: z.number().int().positive().optional(),
}));

const loggedUncappedClients = new Set<string>();


const StateSigningKeysSchema = z.array(z.object({
  kid: z.string().min(1),
  privateJwk: z.object({
    kty: z.literal('EC'),
    crv: z.literal('P-256'),
    x: z.string().min(1),
    y: z.string().min(1),
    d: z.string().min(1),
  }),
})).min(1);

const RequiredStringSchema = z.string().min(1);
// Client IDs and table versions become R2 and KV key segments, so a slash is refused: with one, a
// published key such as clients/q/drafts/r/tables/v.json could equal another client's draft key.
const KeySegmentSchema = z.string().min(1).regex(/^[^/]+$/, 'must not contain a slash');
const ClientIdSchema = KeySegmentSchema;
const IdentifierSchema = z.string().min(1);
const HistoryLimitSchema = z.number().int().nonnegative();

export class OperatorEntrypoint extends WorkerEntrypoint<Cloudflare.Env> {
  async spend(clientId: string) {
    return this.env.SPEND_COUNTER.getByName(ClientIdSchema.parse(clientId)).today();
  }

  async readPointer(clientId: string) {
    return operator.readPointer(this.env, ClientIdSchema.parse(clientId));
  }

  async readControlState(clientId: string) {
    return operator.readControlState(this.env, ClientIdSchema.parse(clientId));
  }

  async control(context: unknown, command: unknown) {
    const parsedContext = OperatorControlContextSchema.parse(context);
    return operator.control(this.env, parsedContext, CoreControlCommandSchema.parse(command));
  }

  /** Private binding only. The caller supplies the same full command it used to publish. */
  async readPublicationRecovery(context: unknown, command: unknown) {
    return operator.readPublicationRecovery(
      this.env,
      OperatorControlContextSchema.parse(context),
      PublicationControlCommandSchema.parse(command),
    );
  }

  /** Private service binding only. The DO owns the run; SQL owns its immutable computed result. */
  async readZoneTestRun(context: unknown, request: unknown) {
    const parsedContext = OperatorControlContextSchema.safeParse(context);
    const parsedRequest = ZoneTestRunReadRequestSchema.safeParse(request);
    if (!parsedContext.success || !parsedRequest.success) return { ok: false as const, reason: 'invalid_request' as const };
    if (parsedContext.data.role === 'merchant') return { ok: false as const, reason: 'forbidden' as const };
    const observed = await operator.readZoneTestRun(this.env, parsedContext.data, parsedRequest.data);
    if (!observed.ok) return observed;
    return {
      ...observed,
      result: await readStoredZoneTestResult(this.env as Parameters<typeof readStoredZoneTestResult>[0], parsedContext.data.clientId, observed.run),
    };
  }

  /** Private binding only. Sample inputs and publication evidence are re-read in Core. */
  async startZoneTest(context: unknown, request: unknown) {
    const parsedContext = OperatorControlContextSchema.safeParse(context);
    const parsedRequest = ZoneTestStartRequestSchema.safeParse(request);
    if (!parsedContext.success || !parsedRequest.success) return { ok: false as const, reason: 'invalid_request' as const };
    return operator.startZoneTest(this.env, parsedContext.data, parsedRequest.data);
  }

  /** Private service binding only. It deliberately has no public fetch route. */
  async sampleCalculation(context: unknown, request: unknown) {
    return calculateSampleSize(this.env, context, request);
  }

  async sectionTestOptions(context: unknown, request: unknown) { return sectionTestOptions(this.env as unknown as Parameters<typeof sectionTestOptions>[0], context, request); }
  async currentMeasurementInput(context: unknown, request: unknown) { return currentMeasurementInput(this.env as unknown as Parameters<typeof currentMeasurementInput>[0], context, request); }

  /** Private binding only. SQL derives all planning facts from trusted history. */
  async calculateZoneTestSample(context: unknown, request: unknown) {
    return calculateZoneTestSample(this.env, context, request);
  }

  /** Private binding only. Browser code never submits result JSON or audit identity. */
  async generateZoneTestResult(context: unknown, request: unknown) {
    return generateZoneTestResult(this.env, context, request);
  }

  /** Private prerequisite observation only; it never activates or journals a run. */
  async launchReadiness(context: unknown, request: unknown) {
    return readProgramLaunchEvidence(this.env as unknown as Parameters<typeof readProgramLaunchEvidence>[0], context, request);
  }
  async protectedLaunchReadiness(context: unknown, request: unknown) { return readLaunchReadiness(this.env as unknown as Parameters<typeof readLaunchReadiness>[0], context, request); }
  async publicationHistory(context: unknown, request: unknown) { return readPublicationHistory(this.env as unknown as Parameters<typeof readPublicationHistory>[0], context, request); }
  async historicalRender(context: unknown, request: unknown) { return readHistoricalRender(this.env as unknown as Parameters<typeof readHistoricalRender>[0], context, request); }
  async programRun(context: unknown, request: unknown) { return readProgramRunForConsole(this.env as unknown as Parameters<typeof readProgramRunForConsole>[0], context, request); }

  /** Private binding only. The Console derives current principal authority. */
  async launchProgram(context: unknown, request: unknown) {
    return launchProgramAction(this.env as unknown as Parameters<typeof launchProgramAction>[0], context, request);
  }

  /** Private binding only. Identity-only final reports use durable admission and immutable SQL completion. */
  async generateProgramReport(context: unknown, request: unknown) {
    return generateProgramReport(this.env as unknown as Parameters<typeof generateProgramReport>[0], context, request);
  }

  async history(clientId: string, limit: number) {
    return operator.history(this.env, ClientIdSchema.parse(clientId), HistoryLimitSchema.parse(limit));
  }

  async uploadInputs(clientId: string, manifestBody: string, copySetBody: string) {
    void clientId; void manifestBody; void copySetBody;
    return { ok: false as const, reason: 'verified_control_required' as const };
  }

  async publish(clientId: string, tableVersion: string, actor: string) {
    void clientId; void tableVersion; void actor;
    return { ok: false as const, reason: 'verified_control_required' as const };
  }

  async rollback(clientId: string, tableVersion: string, actor: string) {
    void clientId; void tableVersion; void actor;
    return { ok: false as const, reason: 'verified_control_required' as const };
  }

  async setProgram(clientId: string, program: 'on' | 'off', actor: string) {
    void clientId; void program; void actor;
    return { ok: false as const, reason: 'verified_control_required' as const };
  }

  async storeCheck(clientId: string, check: unknown) {
    void clientId; void check;
    return { ok: false as const, reason: 'verified_control_required' as const };
  }

  async launch(clientId: string, input: { checkId: string; runId: string; conversionWindowDays: number; refundWindowDays: number; actor: string; joins: { token: boolean; cartKey: boolean } }) {
    void clientId; void input;
    return { ok: false as const, reason: 'unsupported_action' as const };
  }

  async stop(clientId: string, actor: string) { void clientId; void actor; return { ok: false as const, reason: 'verified_control_required' as const }; }
  async markRead(clientId: string, runId: string, actor: string) { void clientId; void runId; void actor; return { ok: false as const, reason: 'verified_control_required' as const }; }

  async setZone(clientId: string, zoneId: string, state: 'off' | 'current', actor: string) {
    void clientId; void zoneId; void state; void actor;
    return { ok: false as const, reason: 'verified_control_required' as const };
  }

  async stopZoneTest(clientId: string, runId: string, actor: string) {
    void clientId; void runId; void actor;
    return { ok: false as const, reason: 'verified_control_required' as const };
  }
}

function parseSecret<T>(value: unknown, schema: z.ZodType<T>): T | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const parsed = schema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

async function readOptionalJson<T>(kv: KVNamespace, key: string, schema: z.ZodType<T>): Promise<T | null> {
  const serialized = await kv.get(key);
  if (serialized === null) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(serialized));
    if (parsed.success) return parsed.data;
  } catch {
    // The same refusal applies to invalid JSON and a schema mismatch.
  }
  throw new TypeError(`invalid configuration ${key}`);
}

async function readJson<T>(kv: KVNamespace, key: string, schema: z.ZodType<T>): Promise<T> {
  const value = await readOptionalJson(kv, key, schema);
  if (value === null) throw new TypeError(`missing configuration ${key}`);
  return value;
}

export function servicesFromEnv(env: Cloudflare.Env): EdgeServices | undefined {
  const clientKeys = parseSecret(env.EDGE_CLIENT_KEYS, EdgeClientKeysSchema);
  // Shopify is one commerce implementation, not a requirement for a kit edge. An absent secret means this edge has
  // no Shopify clients. A present value still has to parse: accepting a typo as an empty client list would silently
  // turn order measurement off.
  const shopifyConnectorSetting = (env as { SHOPIFY_CLIENT_CONNECTORS?: unknown }).SHOPIFY_CLIENT_CONNECTORS;
  const shopifyClients = shopifyConnectorSetting === undefined
    ? {}
    : parseSecret(shopifyConnectorSetting, ShopifyClientConnectorsSchema);
  const warehouseSetting = (env as { WAREHOUSE_ORDER_CLIENTS?: unknown }).WAREHOUSE_ORDER_CLIENTS;
  const warehouseClients = warehouseSetting === undefined
    ? {}
    : parseSecret(warehouseSetting, WarehouseOrderClientsSchema);
  const signingKeys = parseSecret(env.STATE_SIGNING_KEYS, StateSigningKeysSchema);
  const apiKey = RequiredStringSchema.safeParse(env.TYPESAFE_API_KEY);
  const activeKid = RequiredStringSchema.safeParse(env.STATE_SIGNING_ACTIVE_KID);
  // Optional model address: the gateway route in 03, and the release suite's model-unreachable check, which runs on a
  // preview version whose address is broken or slowed (the owner, 2026-09-28). Unset means TypeSafe's own endpoint;
  // anything but an https URL is refused, so a typo cannot silently send requests elsewhere.
  const endpointSetting = (env as { TYPESAFE_ENDPOINT?: unknown }).TYPESAFE_ENDPOINT;
  const modelEndpoint = typeof endpointSetting === 'string' && endpointSetting !== '' ? endpointSetting : undefined;
  if (modelEndpoint !== undefined && !/^https:\/\/[^/]/.test(modelEndpoint)) return undefined;
  if (!clientKeys || !shopifyClients || !warehouseClients || !signingKeys || !apiKey.success || !activeKid.success
    || !env.EDGE_KV || !env.EDGE_R2 || !env.POINTER || !env.REPLAY_GUARD || !env.SESSION_STATE || !env.SPEND_COUNTER || !env.EVENTS) {
    return undefined;
  }

  try {
    const conflictedClientIds = new Set(Object.keys(shopifyClients).filter((clientId) => clientId in warehouseClients));
    for (const clientId of conflictedClientIds) console.error(JSON.stringify({ message: 'multiple order sources configured', clientId }));
    for (const client of Object.values(clientKeys)) {
      if (client.dailyModelCalls === undefined && !loggedUncappedClients.has(client.clientId)) {
        loggedUncappedClients.add(client.clientId);
        console.warn(JSON.stringify({ message: 'model call cap is not configured', clientId: client.clientId }));
      }
    }
    const signer = createStateSigner({ keys: signingKeys, activeKid: activeKid.data });
    return {
      lookupKey: (keyId) => clientKeys[keyId],
      clientKind: (clientId) => Object.values(clientKeys).find((client) => client.clientId === clientId)?.kind ?? 'client',
      activeConfig: async (clientId): Promise<BrandConfig> => {
        const activeVersion = await env.EDGE_KV.get(`clients/${clientId}/config/active`);
        const version = RequiredStringSchema.safeParse(activeVersion);
        if (!version.success) throw new TypeError(`missing active config for ${clientId}`);
        const config = await readJson(env.EDGE_KV, `clients/${clientId}/configs/${version.data}.json`, BrandConfigSchema);
        if (config.clientId !== clientId || config.configVersion !== version.data) {
          throw new TypeError(`configuration identity mismatch for ${clientId}`);
        }
        return config;
      },
      provider: jevProvider({ apiKey: apiKey.data, ...(modelEndpoint ? { endpoint: modelEndpoint } : {}) }),
      budget: (clientId) => {
        const client = Object.values(clientKeys).find((candidate) => candidate.clientId === clientId);
        const cap = client?.dailyModelCalls ?? null;
        const counter = env.SPEND_COUNTER.getByName(clientId);
        return {
          reserve: async (units) => counter.reserve(units, cap),
          recordUsage: async ({ inputTokens, outputTokens }: { inputTokens: number; outputTokens: number }) => counter.recordUsage(inputTokens, outputTokens),
        };
      },
      sessions: env.SESSION_STATE,
      replayGuard: new DurableObjectReplayGuard(env.REPLAY_GUARD),
      signer,
      pointers: new DurableObjectPointerStore(env.POINTER),
      layoutTable: async (clientId: string, tableVersion: string): Promise<LayoutTable | null> => {
        const key = publishedTableKey(clientId, tableVersion);
        const pointer = await env.POINTER.getByName(clientId).read();
        if (pointer?.tableVersion !== tableVersion) return null;
        if (pointer.publication !== undefined && pointer.publication !== null) {
          const exact = await readExactPublishedTable(env.EDGE_R2, env.EDGE_KV, {
            clientId,
            tableVersion,
            rawSourceSha256: pointer.publication.rawSourceSha256,
          });
          return exact.ok ? exact.table : null;
        }
        // Explicit legacy path for pointers written before publication identities.
        const fromKv = await env.EDGE_KV.get(key);
        const serialized = fromKv ?? await (async () => {
          const object = await env.EDGE_R2.get(key);
          return object === null ? null : object.text();
        })();
        if (serialized === null) return null;
        let table: LayoutTable;
        try {
          table = LayoutTableSchema.parse(JSON.parse(serialized));
        } catch {
          throw new TypeError(`invalid configuration ${key}`);
        }
        if (table.clientId !== clientId || table.tableVersion !== tableVersion) {
          throw new TypeError(`table identity mismatch for ${clientId}`);
        }
        return table;
      },
      events: env.EVENTS,
      traitStore: env.EDGE_KV,
      shopifyConnector: (clientId) => {
        if (conflictedClientIds.has(clientId)) return undefined;
        const client = shopifyClients[clientId];
        if (!client) return undefined;
        // Bound: the Workers runtime throws 'Illegal invocation' when fetch is called as another object's method.
        return new ShopifyConnector({ ...client, fetch: globalThis.fetch.bind(globalThis), clock: { now: Date.now } });
      },
      shopifyClientIds: () => Object.keys(shopifyClients).filter((clientId) => !conflictedClientIds.has(clientId)),
      warehouseClientSettings: () => Object.fromEntries(Object.entries(warehouseClients).filter(([clientId]) => !conflictedClientIds.has(clientId))),
      assignmentSalt: (clientId) => {
        const client = shopifyClients[clientId];
        const warehouse = warehouseClients[clientId];
        return conflictedClientIds.has(clientId) ? undefined : client ? decodeAssignmentSalt(client.assignmentSalt) : warehouse ? decodeAssignmentSalt(warehouse.assignmentSalt) : undefined;
      },
    };
  } catch {
    return undefined;
  }
}

export function createEdgeWorker(
  resolveServices: ResolveEdgeServices = servicesFromEnv,
  resolveDatabase: ResolveMeasurementDatabase = measurementDatabaseFromEnv,
): EdgeWorker {
  return {
    async fetch(request, env, ctx): Promise<Response> {
      const { pathname } = new URL(request.url);
      const needsServices = (request.method === 'POST' && (pathname === '/classify' || pathname === '/session-event' || pathname === '/state' || pathname === '/events' || pathname === '/traits'
          || /^\/webhooks\/shopify\/[^/]+$/.test(pathname)))
        || (request.method === 'GET' && (pathname === '/tables/pointer'
          || pathname === '/.well-known/jwks.json'
          || /^\/tables\/[^/]+$/.test(pathname)));
      if (needsServices) {
        const services = await resolveServices(env);
        if (!services) {
          return new Response(JSON.stringify({ error: 'edge_not_configured' }), {
            status: 503,
            headers: { 'content-type': 'application/json; charset=utf-8' },
          });
        }
        const handled = handleEdgeRequest(request, services);
        // A storefront that gives up at its classify deadline disconnects, and the runtime would cancel the rest of
        // this request with it. 03, step 6: the kit edge still completes that one call and keeps the result under
        // (clientId, sessionId), so the next view reads it by /state instead of making a second model call.
        if (pathname === '/classify') ctx?.waitUntil(handled.then(() => undefined, () => undefined));
        return handled;
      }
      return new Response('not found', { status: 404 });
    },
    async scheduled(controller, env, ctx): Promise<void> {
      ctx.waitUntil((async () => {
        const services = await resolveServices(env);
        if (!services) {
          console.error(JSON.stringify({ message: controller.cron === '23 * * * *' ? 'warehouse feed unavailable' : 'order reconciliation unavailable' }));
          return;
        }
        if (controller.cron === '23 * * * *') {
          await pullWarehouseOrders({
            clients: services.warehouseClientSettings?.() ?? {},
            orders: env.EDGE_R2,
            events: services.events,
            log: (line) => console.error(line),
          });
          return;
        }
        await reconcileOrders({
          clientIds: services.shopifyClientIds?.() ?? [],
          shopifyConnector: (clientId) => services.shopifyConnector?.(clientId),
          activeConfig: services.activeConfig,
          events: services.events,
          now: () => new Date(controller.scheduledTime),
          log: (line) => console.error(line),
        });
      })());
    },
    async queue(batch, env): Promise<void> {
      let database: MeasurementDatabase;
      let services: EdgeServices | undefined;
      try {
        database = await resolveDatabase(env);
        services = await resolveServices(env);
        if (!services) throw new TypeError('edge services unavailable');
      } catch {
        console.error(JSON.stringify({ message: 'measurement consumer unavailable', count: batch.messages.length }));
        batch.retryAll();
        return;
      }

      try {
        await consumeMeasurementBatch(batch.messages, database, undefined, {
          activeConfig: services.activeConfig,
          shopifyConnector: (clientId) => services.shopifyConnector?.(clientId),
          assignmentSalt: (clientId) => services.assignmentSalt?.(clientId),
        });
      } finally {
        try {
          await database.close?.();
        } catch {
          console.error(JSON.stringify({ message: 'measurement database close failed' }));
        }
      }
    },
  };
}

export default createEdgeWorker() satisfies ExportedHandler<Cloudflare.Env>;
