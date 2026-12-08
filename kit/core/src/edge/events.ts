import { z } from 'zod';

import {
  EventEnvelopeSchema,
  findForbiddenEventData,
  type EventEnvelope,
  type Traffic,
} from '../contracts/events.js';
import { OrderFactsSchema } from '../contracts/commerce-connector.js';
import { verifyEdgeRequest, type LookupEdgeKey } from './auth.js';

export const MAX_EVENT_COUNT = 100;
export const MAX_QUEUE_MESSAGE_BYTES = 128 * 1_024;
export const MAX_QUEUE_BATCH_BYTES = 256 * 1_024;
const encoder = new TextEncoder();

export const QueuedEventSchema = z.object({
  clientId: z.string().min(1),
  envelope: EventEnvelopeSchema,
}).strict();
export type QueuedEvent = z.infer<typeof QueuedEventSchema>;

export const QueuedOrderEventSchema = z.object({
  kind: z.literal('order_event'),
  clientId: z.string().min(1),
  orderRef: z.string().min(1),
  topic: z.enum(['orders/create', 'orders/updated', 'reconcile', 'warehouse']),
  dedupeKey: z.string().min(1),
  facts: OrderFactsSchema.optional(),
  updatedAt: z.iso.datetime().optional(),
}).strict().superRefine((event, ctx) => {
  if (event.topic === 'warehouse' && (!event.facts || !event.updatedAt)) {
    ctx.addIssue({ code: 'custom', message: 'warehouse order events require facts and updatedAt' });
  }
});
export type QueuedOrderEvent = z.infer<typeof QueuedOrderEventSchema>;

export const QueueMessageSchema = z.union([QueuedEventSchema, QueuedOrderEventSchema]);
export type QueueMessage = z.infer<typeof QueueMessageSchema>;

export function queuedEvent(clientId: string, envelope: EventEnvelope): QueuedEvent {
  return { clientId, envelope };
}

export function queuedOrderEvent(
  clientId: string,
  event: Omit<QueuedOrderEvent, 'kind' | 'clientId'>,
): QueuedOrderEvent {
  return { kind: 'order_event', clientId, ...event };
}

export interface EventQueue {
  sendBatch(messages: Iterable<{ body: QueueMessage; contentType: 'json' }>): Promise<unknown>;
}

export interface HandleEventIngestDependencies {
  lookupKey: LookupEdgeKey;
  queue: EventQueue;
  now: number | (() => number);
  allowTraffic?(clientId: string, traffic: Traffic): boolean;
}

const EventIngestRequestSchema = z.object({
  events: z.array(EventEnvelopeSchema).max(MAX_EVENT_COUNT),
}).strict();

function currentTime(now: HandleEventIngestDependencies['now']): number {
  return typeof now === 'function' ? now() : now;
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

export class EventTooLargeError extends Error {
  override readonly name = 'EventTooLargeError';
}

export function serializedEventBytes(event: QueuedEvent): number {
  return encoder.encode(JSON.stringify(event)).byteLength;
}

export function splitEventBatches(events: readonly QueuedEvent[]): QueuedEvent[][] {
  const batches: QueuedEvent[][] = [];
  let current: QueuedEvent[] = [];
  let currentBytes = 0;

  for (const event of events) {
    const eventBytes = serializedEventBytes(event);
    if (eventBytes > MAX_QUEUE_MESSAGE_BYTES) throw new EventTooLargeError();

    if (current.length >= MAX_EVENT_COUNT || currentBytes + eventBytes > MAX_QUEUE_BATCH_BYTES) {
      batches.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(event);
    currentBytes += eventBytes;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

export async function handleEventIngest(
  request: Request,
  dependencies: HandleEventIngestDependencies,
): Promise<Response> {
  const authenticated = await verifyEdgeRequest(request, dependencies.lookupKey, currentTime(dependencies.now));
  if (!authenticated.ok) return json({ error: authenticated.reason }, 401);

  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return json({ error: 'invalid_request' }, 400);
  }

  if (findForbiddenEventData(input)) return json({ error: 'forbidden_event_data' }, 400);

  const parsed = EventIngestRequestSchema.safeParse(input);
  if (!parsed.success) return json({ error: 'invalid_events' }, 400);
  if (parsed.data.events.some(({ event }) => event.clientId !== authenticated.clientId)) {
    return json({ error: 'client_mismatch' }, 400);
  }
  if (parsed.data.events.some(({ event }) => 'traffic' in event && event.traffic === 'simulated' && dependencies.allowTraffic && !dependencies.allowTraffic(authenticated.clientId, event.traffic))) {
    return json({ error: 'simulated_traffic_not_allowed' }, 400);
  }

  const queuedEvents = parsed.data.events.map((envelope) => queuedEvent(authenticated.clientId, envelope));
  let batches: QueuedEvent[][];
  try {
    batches = splitEventBatches(queuedEvents);
  } catch (error) {
    if (error instanceof EventTooLargeError) return json({ error: 'event_too_large' }, 400);
    throw error;
  }

  for (const batch of batches) {
    await dependencies.queue.sendBatch(batch.map((body) => ({ body, contentType: 'json' as const })));
  }
  return json({ accepted: parsed.data.events.length }, 202);
}
