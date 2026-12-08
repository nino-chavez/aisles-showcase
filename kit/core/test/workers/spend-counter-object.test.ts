import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

describe('SpendCounterObject', () => {
  it('refuses the reservation beyond a daily cap and resets at the next UTC day', async () => {
    const counter = env.SPEND_COUNTER.getByName('client-a:cap-boundary');
    const firstDay = Date.parse('2026-10-01T23:59:59.000Z');
    const secondDay = Date.parse('2026-10-02T00:00:00.000Z');

    expect(await counter.reserve(2, 3, firstDay)).toBe(true);
    expect(await counter.reserve(1, 3, firstDay)).toBe(true);
    // Break-check: the one call that crosses the cap must be refused.
    expect(await counter.reserve(1, 3, firstDay)).toBe(false);
    expect(await counter.today(firstDay)).toMatchObject({ day: '2026-10-01', calls: 3 });
    expect(await counter.reserve(1, 3, secondDay)).toBe(true);
    expect(await counter.today(secondDay)).toMatchObject({ day: '2026-10-02', calls: 1 });
  });

  it('serializes concurrent reservations without exceeding the cap', async () => {
    const counter = env.SPEND_COUNTER.getByName('client-a:concurrent-cap');
    const now = Date.parse('2026-10-01T12:00:00.000Z');

    const reservations = await Promise.all([counter.reserve(1, 1, now), counter.reserve(1, 1, now)]);

    expect(reservations.filter(Boolean)).toHaveLength(1);
    expect(await counter.today(now)).toMatchObject({ calls: 1 });
  });

  it('counts without a configured cap', async () => {
    const counter = env.SPEND_COUNTER.getByName('client-a:uncapped');
    const now = Date.parse('2026-10-01T12:00:00.000Z');

    expect(await counter.reserve(3, null, now)).toBe(true);
    expect(await counter.reserve(3, null, now)).toBe(true);
    expect(await counter.today(now)).toMatchObject({ calls: 6 });
  });

  it('keeps the day token totals alongside its call count', async () => {
    const counter = env.SPEND_COUNTER.getByName('client-a:usage');
    const now = Date.parse('2026-10-01T12:00:00.000Z');

    expect(await counter.reserve(1, 3, now)).toBe(true);
    await counter.recordUsage(12, 8, now);

    expect(await counter.today(now)).toEqual({ day: '2026-10-01', calls: 1, inputTokens: 12, outputTokens: 8 });
  });
});
