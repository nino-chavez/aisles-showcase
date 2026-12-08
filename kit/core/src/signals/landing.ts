import type { BrandConfig, LandingConfig } from '../contracts/brand-config.js';
import type { LandingFacts } from './first-view.js';

export type DeviceClass = 'desktop' | 'mobile' | 'tablet';

export interface LandingRequest {
  url: URL | string;
  referrer: string | null | undefined;
  landedAt: Date;
  search: string | null | undefined;
  /** Classified by the host from the landing request or GA4 device.category. */
  deviceClass: DeviceClass;
}

/** Binds validated brand-owned hosts to the landing config used for fact derivation. */
export function landingConfigForFacts(config: Pick<BrandConfig, 'landing'>): LandingConfig {
  return config.landing;
}

function urlOf(value: URL | string): URL {
  return value instanceof URL ? value : new URL(value);
}

function referrerHost(referrer: string | null | undefined): string | null {
  if (!referrer) return null;
  try {
    return new URL(referrer).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function hostMatches(host: string, configuredHost: string): boolean {
  const normalized = configuredHost.toLowerCase();
  return host === normalized || host.endsWith(`.${normalized}`);
}

function referrerClass(
  referrer: string | null | undefined,
  ownHosts: readonly string[],
  landing: LandingConfig,
): string {
  const host = referrerHost(referrer);
  if (!host || ownHosts.some((ownHost) => host === ownHost.toLowerCase())) return 'direct';

  for (const configuredClass of landing.referrerClasses) {
    if (configuredClass.hosts.some((configuredHost) => hostMatches(host, configuredHost))) {
      return configuredClass.class;
    }
  }
  return 'other';
}

function allowedUtm(url: URL, key: 'source' | 'medium' | 'campaign', landing: LandingConfig): string | null {
  const value = url.searchParams.get(`utm_${key}`);
  if (value === null) return null;
  return landing.utmAllow[key].includes(value) ? value : 'other';
}

function localTime(landedAt: Date, timeZone: string): Pick<LandingFacts, 'landingHourLocal' | 'landingWeekday'> {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(landedAt);
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((candidate) => candidate.type === type)?.value ?? '';
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(part('weekday')) + 1;

  return { landingHourLocal: Number(part('hour')), landingWeekday: weekday };
}

function containsWord(search: string, word: string): boolean {
  return new RegExp(`\\b${word.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}\\b`, 'i').test(search);
}

function matchedCategories(search: string, landing: LandingConfig): string[] {
  return landing.searchCategories
    .filter(({ words }) => words.some((word) => containsWord(search, word)))
    .map(({ categoryId }) => categoryId);
}

function cueFlags(search: string, cueSets: readonly { id: string; words: readonly string[] }[]): Record<string, boolean> {
  return Object.fromEntries(cueSets.map(({ id, words }) => [id, words.some((word) => containsWord(search, word))]));
}

/** Turns landing-only request context into the extract shape shared by the host and audit. */
export function deriveLandingFacts(
  request: LandingRequest,
  landing: LandingConfig,
  cueSets: readonly { id: string; words: readonly string[] }[],
): LandingFacts {
  const url = urlOf(request.url);
  const matchedRoute = landing.routes.find(({ pattern }) => new RegExp(pattern).test(url.pathname));
  const search = request.search ?? '';

  return {
    ...localTime(request.landedAt, landing.timeZone),
    landingPageType: matchedRoute?.pageType ?? 'other',
    routeTemplate: matchedRoute?.template ?? 'other',
    referrerClass: referrerClass(request.referrer, landing.ownHosts, landing),
    utmSource: allowedUtm(url, 'source', landing),
    utmMedium: allowedUtm(url, 'medium', landing),
    utmCampaign: allowedUtm(url, 'campaign', landing),
    deviceClass: request.deviceClass,
    searchPresent: search.length > 0,
    searchCategories: matchedCategories(search, landing),
    cues: cueFlags(search, cueSets),
  };
}
