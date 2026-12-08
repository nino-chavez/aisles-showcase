import { describe, expect, it, vi } from 'vitest';

import type { EventEnvelope } from '../../src/contracts/events.js';
import { signEdgeRequest } from '../../src/edge/auth.js';
import {
  handleEventIngest,
  MAX_QUEUE_BATCH_BYTES,
  queuedEvent,
  serializedEventBytes,
  splitEventBatches,
  type EventQueue,
  type QueuedEvent,
} from '../../src/edge/events.js';
import { clonedMeasurementEvents } from '../fixtures/measurement-events.js';

const KEY = { clientId: 'client-a', secret: 'synthetic-secret' };

async function signedEvents(events: unknown): Promise<Request> {
  const body = JSON.stringify({ events });
  const headers = await signEdgeRequest({
    method: 'POST',
    path: '/events',
    created: Math.floor(Date.now() / 1_000),
    body,
    keyId: 'key-a',
    secret: KEY.secret,
  });
  return new Request('https://edge.test/events', { method: 'POST', headers, body });
}

function dependencies(queue: EventQueue) {
  return {
    lookupKey: async (keyId: string) => keyId === 'key-a' ? KEY : undefined,
    queue,
    now: Date.now(),
  };
}

describe('POST /events', () => {
  it('authenticates the signed request and queues one message per event', async () => {
    const sent: { body: QueuedEvent; contentType: 'json' }[][] = [];
    const sendBatch = vi.fn(async (messages: Iterable<{ body: QueuedEvent; contentType: 'json' }>) => {
      sent.push([...messages]);
    });
    const events = clonedMeasurementEvents();

    const response = await handleEventIngest(await signedEvents(events), dependencies({ sendBatch }));

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ accepted: 6 });
    expect(sendBatch).toHaveBeenCalledOnce();
    expect(sent[0]).toEqual(events.map((envelope) => ({
      body: { clientId: KEY.clientId, envelope },
      contentType: 'json',
    })));
  });

  it('refuses the whole request on a schema error without queueing or echoing content', async () => {
    const sendBatch = vi.fn(async () => undefined);
    const events = clonedMeasurementEvents() as unknown as { event: Record<string, unknown> }[];
    delete events[1]!.event.clientId;

    const response = await handleEventIngest(await signedEvents(events), dependencies({ sendBatch }));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_events' });
    expect(sendBatch).not.toHaveBeenCalled();
  });

  it('refuses forbidden data without queueing or echoing content', async () => {
    const sendBatch = vi.fn(async () => undefined);
    const events = clonedMeasurementEvents() as unknown as { event: Record<string, unknown> }[];
    events[0]!.event.orderNotes = 'sensitive-content-must-not-echo';

    const response = await handleEventIngest(await signedEvents(events), dependencies({ sendBatch }));
    const body = await response.text();

    expect(response.status).toBe(400);
    expect(JSON.parse(body)).toEqual({ error: 'forbidden_event_data' });
    expect(body).not.toContain('sensitive-content-must-not-echo');
    expect(sendBatch).not.toHaveBeenCalled();
  });

  it('refuses the whole request when one event belongs to another client', async () => {
    const sendBatch = vi.fn(async () => undefined);
    const events = clonedMeasurementEvents();
    events[4]!.event.clientId = 'client-b';

    const response = await handleEventIngest(await signedEvents(events), dependencies({ sendBatch }));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'client_mismatch' });
    expect(sendBatch).not.toHaveBeenCalled();
  });

  it('refuses more than 100 events as one request', async () => {
    const sendBatch = vi.fn(async () => undefined);
    const event = clonedMeasurementEvents()[0]!;

    const response = await handleEventIngest(
      await signedEvents(Array.from({ length: 101 }, () => event)),
      dependencies({ sendBatch }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_events' });
    expect(sendBatch).not.toHaveBeenCalled();
  });
});

describe('event queue batching', () => {
  it('splits before a sendBatch would exceed 100 messages', () => {
    const event = clonedMeasurementEvents()[0]!;
    expect(splitEventBatches(Array.from({ length: 101 }, () => queuedEvent(KEY.clientId, event))).map((batch) => batch.length))
      .toEqual([100, 1]);
  });

  it('splits before a sendBatch would exceed 256 KB', () => {
    const base = clonedMeasurementEvents()[2]! as Extract<EventEnvelope, { kind: 'render_report' }>;
    const events = Array.from({ length: 4 }, (_, index) => queuedEvent(KEY.clientId, {
      ...structuredClone(base),
      event: {
        ...structuredClone(base.event),
        contentHash: `${index}-${'x'.repeat(70 * 1_024)}`,
      },
    }));

    const batches = splitEventBatches(events);

    expect(batches.map((batch) => batch.length)).toEqual([3, 1]);
    expect(batches.every((batch) => batch.reduce((total, event) => total + serializedEventBytes(event), 0)
      <= MAX_QUEUE_BATCH_BYTES)).toBe(true);
  });
});
