import { describe, expect, it } from 'vitest';

import {
  VISITOR_REFRESH_MS,
  prepareConsentAndCookies,
} from '../../src/adapter/consent-and-cookies.js';

const now = 1_790_000_000_000;

function bytes(...values: number[]): Uint8Array {
  return Uint8Array.from(values);
}

function randomSequence(...values: Uint8Array[]): (length: number) => Uint8Array {
  let index = 0;
  return (length) => {
    const next = values[index++];
    if (next === undefined || next.length !== length) throw new Error('unexpected random byte request');
    return next;
  };
}

function options(overrides: Partial<Parameters<typeof prepareConsentAndCookies>[1]> = {}) {
  return {
    now: () => now,
    randomBytes: randomSequence(bytes(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15), bytes(16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31)),
    consent: () => 'granted' as const,
    ...overrides,
  };
}

describe('consent and request cookies', () => {
  it('mints the versioned visitor and rolling session cookies with the required attributes', () => {
    const result = prepareConsentAndCookies(new Request('https://store.invalid/'), options());

    expect(result).toMatchObject({
      consent: 'granted',
      visitorId: 'AAECAwQFBgcICQoLDA0ODw',
      sessionId: 'EBESExQVFhcYGRobHB0eHw',
      isPrefetch: false,
    });
    expect(result.setCookies).toEqual([
      `aisles_vid=v1.AAECAwQFBgcICQoLDA0ODw.${Math.floor(now / 1_000)}; Max-Age=34560000; Path=/; HttpOnly; Secure; SameSite=Lax`,
      'aisles_sid=EBESExQVFhcYGRobHB0eHw; Max-Age=1800; Path=/; HttpOnly; Secure; SameSite=Lax',
    ]);
  });

  it('keeps a recent valid visitor ID but always rolls the session expiry', () => {
    const visitor = `v1.recentVisitorValue1234.${Math.floor((now - VISITOR_REFRESH_MS + 1) / 1_000)}`;
    const result = prepareConsentAndCookies(new Request('https://store.invalid/', {
      headers: { cookie: `aisles_vid=${visitor}; aisles_sid=priorSessionValue12345` },
    }), options({ randomBytes: randomSequence(bytes(16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31)) }));

    expect(result.visitorId).toBe('recentVisitorValue1234');
    expect(result.sessionId).toBe('priorSessionValue12345');
    expect(result.setCookies).toEqual([
      'aisles_sid=priorSessionValue12345; Max-Age=1800; Path=/; HttpOnly; Secure; SameSite=Lax',
    ]);
  });

  it('reissues an older visitor cookie using the same visitor identity', () => {
    const visitor = `v1.oldVisitorValue1234567.${Math.floor((now - VISITOR_REFRESH_MS - 1) / 1_000)}`;
    const result = prepareConsentAndCookies(new Request('https://store.invalid/', {
      headers: { cookie: `aisles_vid=${visitor}; aisles_sid=priorSessionValue12345` },
    }), options({ randomBytes: randomSequence() }));

    expect(result.visitorId).toBe('oldVisitorValue1234567');
    expect(result.setCookies).toEqual([
      `aisles_vid=${visitor.replace(/\d+$/, String(Math.floor(now / 1_000)))}; Max-Age=34560000; Path=/; HttpOnly; Secure; SameSite=Lax`,
      'aisles_sid=priorSessionValue12345; Max-Age=1800; Path=/; HttpOnly; Secure; SameSite=Lax',
    ]);
  });

  it('replaces malformed identifiers instead of using them', () => {
    const result = prepareConsentAndCookies(new Request('https://store.invalid/', {
      headers: { cookie: 'aisles_vid=v1.not-valid.123; aisles_sid=bad session' },
    }), options());

    expect(result.visitorId).toBe('AAECAwQFBgcICQoLDA0ODw');
    expect(result.sessionId).toBe('EBESExQVFhcYGRobHB0eHw');
    expect(result.setCookies).toHaveLength(2);
  });

  it('returns the default-only path without identifiers when consent is absent', () => {
    const randomBytes = randomSequence();
    const result = prepareConsentAndCookies(new Request('https://store.invalid/'), options({ consent: () => 'denied', randomBytes }));

    expect(result).toEqual({ consent: 'denied', visitorId: null, sessionId: null, setCookies: [], isPrefetch: false });
  });

  it('recognizes prefetch as a Sec-Purpose token or an injected host decision', () => {
    const headerPrefetch = prepareConsentAndCookies(new Request('https://store.invalid/', { headers: { 'sec-purpose': 'navigate, prefetch' } }), options());
    const hostPrefetch = prepareConsentAndCookies(new Request('https://store.invalid/'), options({ isPrefetch: () => true }));

    expect(headerPrefetch.isPrefetch).toBe(true);
    expect(hostPrefetch.isPrefetch).toBe(true);
  });
});
