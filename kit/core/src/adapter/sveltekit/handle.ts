import { buildExposureEvent, buildRenderReportEvent, sha256Hex } from '../events.js';
import type { RequestDecision } from '../request-decision.js';
import type { RequestHook } from '../request-hook.js';
import { createRenderReportCollector, type RenderReportCollector } from './report.js';

export interface SvelteKitEvent {
  request: Request;
  locals: Record<string, unknown>;
  platform?: {
    context?: {
      waitUntil(promise: Promise<unknown>): void;
    };
  };
}

export interface AislesLocals {
  aisles: RequestDecision;
  aislesReport: RenderReportCollector;
}

export interface SvelteKitHandleInput<Event extends SvelteKitEvent = SvelteKitEvent> {
  event: Event;
  resolve(event: Event): Response | Promise<Response>;
}

export interface AislesHandleOptions {
  now?(): number;
}

function keepAlive(event: SvelteKitEvent, promise: Promise<unknown>): void {
  event.platform?.context?.waitUntil(promise);
  void promise.catch(() => undefined);
}

export function createAislesHandle(requestHook: RequestHook, options: AislesHandleOptions = {}) {
  const now = options.now ?? Date.now;
  return async function handle<Event extends SvelteKitEvent>({
    event,
    resolve,
  }: SvelteKitHandleInput<Event>): Promise<Response> {
    const traits = await requestHook.handleTraits(event.request);
    if (traits !== null) return traits;
    const signals = await requestHook.handleSignals(event.request);
    if (signals !== null) return signals;
    const decision = await requestHook.handle(event.request);
    event.locals.aisles = decision;
    const report = createRenderReportCollector();
    event.locals.aislesReport = report;

    if (decision.background.length > 0) {
      event.platform?.context?.waitUntil(Promise.all(decision.background));
    }

    const renderStartedAt = now();
    let response: Response;
    try {
      response = await resolve(event);
    } catch (error) {
      if (decision.group !== 'excluded' && decision.pageType !== '') {
        const finishedAt = now();
        const at = new Date(finishedAt).toISOString();
        keepAlive(event, (async () => {
          const exposure = await buildExposureEvent({
            clientId: requestHook.clientId,
            requestId: requestHook.requestId(),
            decision,
            url: new URL(event.request.url),
            responseMs: finishedAt - renderStartedAt,
            outcome: 'error',
            contentHash: null,
            at,
            expiresAt: requestHook.expiresAt(at),
          });
          await requestHook.sendEvents([exposure]);
          await requestHook.sessionPageFact(event.request, decision);
        })().catch(() => {
          console.error(JSON.stringify({ message: 'aisles event send failed', reasonCode: 'event_send_failed' }));
        }));
      }
      throw error;
    }

    if (decision.group !== 'excluded' && decision.pageType !== '') {
      const finishedAt = now();
      const renderedAt = new Date(finishedAt).toISOString();
      const responseBody = response.body === null ? null : response.clone().arrayBuffer();
      keepAlive(event, (async () => {
        const contentHash = responseBody === null ? null : await sha256Hex(await responseBody);
        const expiresAt = requestHook.expiresAt(renderedAt);
        const exposure = await buildExposureEvent({
          clientId: requestHook.clientId,
          requestId: requestHook.requestId(),
          decision,
          url: new URL(event.request.url),
          responseMs: finishedAt - renderStartedAt,
          outcome: response.ok ? 'ok' : 'error',
          contentHash,
          at: renderedAt,
          expiresAt,
          zones: report.zones(),
        });
        const events = [exposure];
        if (contentHash !== null) {
          events.push(await buildRenderReportEvent({
            clientId: requestHook.clientId,
            decision,
            url: new URL(event.request.url),
            contentHash,
            renderedAt,
            renderMs: finishedAt - renderStartedAt,
            expiresAt,
            zones: report.zones(),
          }));
        }
        await requestHook.sendEvents(events);
        await requestHook.sessionPageFact(event.request, decision);
      })().catch(() => {
        console.error(JSON.stringify({ message: 'aisles event send failed', reasonCode: 'event_send_failed' }));
      }));
    }

    const simulatedSegment = decision.traffic === 'simulated' ? decision.state ?? 'default' : null;
    if (decision.setCookies.length === 0 && simulatedSegment === null && decision.cacheControl == null) return response;

    const headers = new Headers(response.headers);
    for (const cookie of decision.setCookies) headers.append('set-cookie', cookie);
    if (simulatedSegment !== null) headers.set('X-Aisles-Segment', simulatedSegment);
    if (decision.cacheControl !== undefined && decision.cacheControl !== null) headers.set('cache-control', decision.cacheControl);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}
