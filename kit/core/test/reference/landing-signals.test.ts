import { describe, expect, it } from 'vitest';

import { kibbleBrandConfig } from '../../fixtures/reference/kibble/brand-config.js';
import { kettlewickBrandConfig } from '../../fixtures/reference/kettlewick/brand-config.js';
import { openhourBrandConfig } from '../../fixtures/reference/openhour/brand-config.js';
import type { BrandConfig } from '../../src/contracts/brand-config.js';
import { deriveFirstViewSignals } from '../../src/signals/first-view.js';
import { deriveLandingFacts } from '../../src/signals/landing.js';

const referenceLandings: ReadonlyArray<{
  name: string;
  config: BrandConfig;
  source: string;
  medium: string;
  campaign: string;
}> = [
  { name: 'Kibble', config: kibbleBrandConfig, source: 'search', medium: 'cpc', campaign: 'routine' },
  { name: 'Kettlewick', config: kettlewickBrandConfig, source: 'email', medium: 'email', campaign: 'new-kitchen' },
  { name: 'Openhour', config: openhourBrandConfig, source: 'trade', medium: 'referral', campaign: 'bulk-supply' },
];

describe('reference landing campaign vocabulary', () => {
  it.each(referenceLandings)('$name derives its declared campaign values and search referrer class', ({ config, source, medium, campaign }) => {
    const facts = deriveLandingFacts({
      url: `https://${config.landing.ownHosts[0]}/?utm_source=${source}&utm_medium=${medium}&utm_campaign=${campaign}`,
      referrer: 'https://search.example/',
      landedAt: new Date('2026-10-01T15:00:00Z'),
      search: null,
      deviceClass: 'desktop',
    }, config.landing, config.cueSets);

    const values = Object.fromEntries(deriveFirstViewSignals(facts, config.signals)
      .filter(({ id }) => ['utm_source', 'utm_medium', 'utm_campaign', 'referrer_class'].includes(id))
      .map(({ id, value }) => [id, value]));

    expect(values).toEqual({
      utm_source: source,
      utm_medium: medium,
      utm_campaign: campaign,
      referrer_class: 'search',
    });
  });
});

describe('reference referrer classes', () => {
  const cases: ReadonlyArray<[string, string]> = [
    ['https://www.google.com/', 'search'],
    ['https://www.google.com/url?q=https%3A%2F%2Fshop.example%2F', 'search'],
    ['https://www.bing.com/search?q=x', 'search'],
    ['https://mail.google.com/mail/u/0/', 'email'],
    ['https://outlook.live.com/mail/0/', 'email'],
    ['https://l.facebook.com/l.php?u=x', 'social'],
    ['https://t.co/abc', 'social'],
    ['https://search.example/', 'search'],
    ['https://mail.example/', 'email'],
    ['https://social.example/', 'social'],
    ['https://unlisted.example.org/', 'other'],
  ];

  it.each(referenceLandings.flatMap(({ name, config }) => cases.map(([referrer, expected]) => ({ name, config, referrer, expected }))))(
    '$name classifies $referrer as $expected',
    ({ config, referrer, expected }) => {
      const facts = deriveLandingFacts({
        url: `https://${config.landing.ownHosts[0]}/`,
        referrer,
        landedAt: new Date('2026-10-02T17:12:00Z'),
        search: null,
        deviceClass: 'desktop',
      }, config.landing, config.cueSets);
      expect(facts.referrerClass).toBe(expected);
    },
  );
});
