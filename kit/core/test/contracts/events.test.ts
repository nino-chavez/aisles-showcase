import { describe, expect, it } from 'vitest';

import {
  CartLinkSchema,
  EventEnvelopeSchema,
  ExposureSchema,
  findForbiddenEventData,
  measurementExpiresAt,
  OutcomeSchema,
  SessionRecordSchema,
} from '../../src/contracts/events.js';
import { clonedMeasurementEvents } from '../fixtures/measurement-events.js';

describe('measurement event contracts', () => {
  it.each(clonedMeasurementEvents().map((envelope) => [envelope.kind, envelope] as const))(
    'accepts a valid %s event',
    (_kind, envelope) => {
      expect(EventEnvelopeSchema.parse(envelope)).toEqual(envelope);
    },
  );

  it.each(clonedMeasurementEvents().map((envelope) => [envelope.kind, envelope] as const))(
    'refuses a %s event with a missing required field',
    (_kind, envelope) => {
      const invalid = structuredClone(envelope) as unknown as { event: Record<string, unknown> };
      delete invalid.event.clientId;
      expect(EventEnvelopeSchema.safeParse(invalid).success).toBe(false);
    },
  );
});

it('defaults an old event without traffic to shopper', () => {
  const old = structuredClone(clonedMeasurementEvents()[0]!) as unknown as { event: Record<string, unknown> };
  delete old.event.traffic;
  expect(EventEnvelopeSchema.parse(old)).toMatchObject({ event: { traffic: 'shopper' } });
});

it('accepts an older reclassification without traffic and retains it when present', () => {
  const reclassification = structuredClone(clonedMeasurementEvents().find((event) => event.kind === 'reclassification')!);
  delete (reclassification as { event: { traffic?: string } }).event.traffic;
  expect(EventEnvelopeSchema.safeParse(reclassification).success).toBe(true);
  expect(EventEnvelopeSchema.parse(clonedMeasurementEvents().find((event) => event.kind === 'reclassification')!))
    .toMatchObject({ event: { traffic: 'shopper' } });
});

it('keeps legacy outcome traffic unknown while accepting explicit provenance', () => {
  const outcome = structuredClone(clonedMeasurementEvents().find((event) => event.kind === 'outcome')!);
  expect(OutcomeSchema.parse(outcome.event)).not.toHaveProperty('traffic');
  expect(OutcomeSchema.parse({ ...outcome.event, traffic: 'synthetic' }).traffic).toBe('synthetic');
  expect(OutcomeSchema.parse({ ...outcome.event, traffic: null }).traffic).toBeNull();
});

describe('exposure before the pointer is read', () => {
  it('accepts an exposure whose pointer has not been read yet', () => {
    const exposure = clonedMeasurementEvents().find((envelope) => envelope.kind === 'exposure')!;
    const unread = structuredClone(exposure) as typeof exposure & { event: { pointer: { snapshotId: string; tableVersion: string | null; generation: number } } };
    unread.event.pointer = { ...unread.event.pointer, snapshotId: '', tableVersion: null, generation: 0 };
    expect(EventEnvelopeSchema.safeParse(unread).success).toBe(true);
  });

  it('accepts an exposure from an adapter before visitor attribution', () => {
    const exposure = structuredClone(clonedMeasurementEvents().find((envelope) => envelope.kind === 'exposure')!) as {
      event: Record<string, unknown>;
    };
    delete exposure.event.visitorHash;
    delete exposure.event.group;

    expect(EventEnvelopeSchema.safeParse(exposure).success).toBe(true);
  });
});

describe('measurement retention', () => {
  const measurement = {
    horizon: '2026-12-31',
    conversionWindowDays: 7,
    refundWindowDays: 30,
  };

  it('expires after the horizon plus both measurement windows when the horizon is later', () => {
    expect(measurementExpiresAt(measurement, '2026-09-29T16:00:00.000Z'))
      .toBe('2027-02-06T00:00:00.000Z');
  });

  it('expires after the record time plus both measurement windows when the record is later', () => {
    expect(measurementExpiresAt(measurement, '2027-01-15T12:30:00.000Z'))
      .toBe('2027-02-21T12:30:00.000Z');
  });
});

describe('landing session records', () => {
  it('accepts assignment-unit metadata only as closed values and a keyed hash', () => {
    const record = structuredClone(clonedMeasurementEvents()[0]!) as Extract<
      ReturnType<typeof clonedMeasurementEvents>[number],
      { kind: 'session_record' }
    >;
    expect(SessionRecordSchema.safeParse({ ...record.event, assignmentUnit: 'location', unitHash: 'keyed-location-hash' }).success).toBe(true);
    expect(SessionRecordSchema.safeParse({ ...record.event, assignmentUnit: 'company', unitHash: 'keyed-location-hash' }).success).toBe(false);
  });

  it.each(['timeout', 'error', 'budget_refused'] as const)('accepts a %s landing with no state', (outcome) => {
    const record = structuredClone(clonedMeasurementEvents()[0]!) as Extract<
      ReturnType<typeof clonedMeasurementEvents>[number],
      { kind: 'session_record' }
    >;
    const landing = {
      ...record.event.landing,
      state: null,
      probabilities: null,
      certainty: null,
      outcome,
    };

    expect(SessionRecordSchema.safeParse({ ...record.event, landing }).success).toBe(true);
  });

  it('refuses a successful landing with no state', () => {
    const record = structuredClone(clonedMeasurementEvents()[0]!) as Extract<
      ReturnType<typeof clonedMeasurementEvents>[number],
      { kind: 'session_record' }
    >;
    const landing = {
      ...record.event.landing,
      state: null,
      probabilities: null,
      certainty: null,
    };

    expect(SessionRecordSchema.safeParse({ ...record.event, landing }).success).toBe(false);
  });
});

describe('assignment unit invariants', () => {
  it.each([
    ['session record', SessionRecordSchema, clonedMeasurementEvents().find((event) => event.kind === 'session_record')!.event],
    ['exposure', ExposureSchema, clonedMeasurementEvents().find((event) => event.kind === 'exposure')!.event],
    ['cart link', CartLinkSchema, clonedMeasurementEvents().find((event) => event.kind === 'cart_link')!.event],
    ['outcome', OutcomeSchema, clonedMeasurementEvents().find((event) => event.kind === 'outcome')!.event],
  ])('%s requires a hash only for location assignments', (_kind, schema, event) => {
    expect(schema.safeParse({ ...event, assignmentUnit: 'location', unitHash: 'location-hash' }).success).toBe(true);
    expect(schema.safeParse({ ...event, assignmentUnit: 'visitor' }).success).toBe(true);
    expect(schema.safeParse({ ...event }).success).toBe(true);
    expect(schema.safeParse({ ...event, assignmentUnit: 'location' }).success).toBe(false);
    expect(schema.safeParse({ ...event, assignmentUnit: 'visitor', unitHash: 'location-hash' }).success).toBe(false);
  });
});

describe('forbidden event data', () => {
  const forbiddenFields = [
    'email',
    'name',
    'phone',
    'postalAddress',
    'ipAddress',
    'visitorId',
    'customerId',
    'rawSearch',
    'typedText',
    'referrerUrl',
    'paymentDetails',
    'orderNotes',
  ];

  it.each(forbiddenFields)('refuses the forbidden field %s at any depth', (field) => {
    const envelope = structuredClone(clonedMeasurementEvents()[0]) as unknown as {
      event: { landing: { provider: Record<string, unknown> } };
    };
    envelope.event.landing.provider.safeWrapper = { deeper: { [field]: 'must-not-enter-measurement' } };

    expect(findForbiddenEventData(envelope)).toMatchObject({ reason: 'forbidden_field' });
    expect(EventEnvelopeSchema.safeParse(envelope).success).toBe(false);
  });

  it.each([
    ['email address', 'shopper@example.com'],
    ['IPv4 address', '192.0.2.15'],
    ['IPv6 address', '2001:db8::15'],
    ['full referrer URL', 'https://search.example/results?q=raw'],
  ])('refuses a forbidden %s by value shape', (_label, value) => {
    const envelope = clonedMeasurementEvents()[0]! as Extract<
      ReturnType<typeof clonedMeasurementEvents>[number],
      { kind: 'session_record' }
    >;
    envelope.event.landing.signals[0]!.value = value;

    expect(findForbiddenEventData(envelope)).toMatchObject({ reason: 'forbidden_value' });
    expect(EventEnvelopeSchema.safeParse(envelope).success).toBe(false);
  });
});
