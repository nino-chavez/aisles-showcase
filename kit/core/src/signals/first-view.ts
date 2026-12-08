import { z } from 'zod';

import type { SignalDef } from '../contracts/brand-config.js';

export const LandingFactsSchema = z.object({
  landingHourLocal: z.number().int().min(0).max(23),
  landingWeekday: z.number().int().min(1).max(7),
  landingPageType: z.string(),
  routeTemplate: z.string(),
  referrerClass: z.string(),
  utmSource: z.string().nullable(),
  utmMedium: z.string().nullable(),
  utmCampaign: z.string().nullable(),
  deviceClass: z.enum(['desktop', 'mobile', 'tablet']),
  searchPresent: z.boolean(),
  searchCategories: z.array(z.string()),
  cues: z.record(z.string(), z.boolean()),
}).strict();
export type LandingFacts = z.infer<typeof LandingFactsSchema>;

export type FirstViewSignal = { id: string; value: string; meaning: string };
export type FirstViewSignalErrorCode = 'missing_signal_def' | 'value_outside_signal_def';

export class FirstViewSignalError extends Error {
  override readonly name = 'FirstViewSignalError';

  constructor(
    readonly code: FirstViewSignalErrorCode,
    readonly signalId: string,
    readonly value?: string,
  ) {
    super(code === 'missing_signal_def'
      ? `Missing signal definition for ${signalId}`
      : `Value ${JSON.stringify(value)} is outside the vocabulary for ${signalId}`);
  }
}

// QUESTION: 02 names these signals but does not set IDs. These are the orchestrator's defaults.
const BASE_SIGNAL_IDS = [
  'page_type',
  'route_template',
  'referrer_class',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'device_class',
  'day_part',
  'weekday',
  'search_present',
  'search_category',
] as const;

// QUESTION: 02 says four assumed bands but does not set their edges. These are the orchestrator's defaults.
function dayPart(hour: number): string {
  if (hour <= 5) return 'night';
  if (hour <= 11) return 'morning';
  if (hour <= 17) return 'afternoon';
  return 'evening';
}

// QUESTION: 02 says seven days but does not set numbering. The orchestrator defaults to BigQuery DAYOFWEEK.
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;

// QUESTION: 02 does not name a null campaign value. The orchestrator's default is "none".
function campaignValue(value: string | null): string {
  return value ?? 'none';
}

// QUESTION: 02 says present or not but does not name the values. The orchestrator defaults to yes/no.
function booleanValue(value: boolean): string {
  return value ? 'yes' : 'no';
}

// QUESTION: 02 allows multiple matched categories but each signal carries one value. The orchestrator
// defaults to none, the single category ID, or several so the rule baseline keeps one value per ID.
function searchCategory(categories: readonly string[]): string {
  if (categories.length === 0) return 'none';
  if (categories.length === 1) return categories[0]!;
  return 'several';
}

function derivedValues(facts: LandingFacts): FirstViewSignal[] {
  const baseValues: Record<(typeof BASE_SIGNAL_IDS)[number], string> = {
    page_type: facts.landingPageType,
    route_template: facts.routeTemplate,
    referrer_class: facts.referrerClass,
    utm_source: campaignValue(facts.utmSource),
    utm_medium: campaignValue(facts.utmMedium),
    utm_campaign: campaignValue(facts.utmCampaign),
    device_class: facts.deviceClass,
    day_part: dayPart(facts.landingHourLocal),
    weekday: WEEKDAYS[facts.landingWeekday - 1]!,
    search_present: booleanValue(facts.searchPresent),
    search_category: searchCategory(facts.searchCategories),
  };

  return [
    ...BASE_SIGNAL_IDS.map((id) => ({ id, value: baseValues[id], meaning: '' })),
    ...Object.keys(facts.cues)
      .sort()
      .map((cueSetId) => ({ id: `cue_${cueSetId}`, value: booleanValue(facts.cues[cueSetId]!), meaning: '' })),
  ];
}

export function deriveFirstViewSignals(
  facts: LandingFacts,
  signalDefs: readonly SignalDef[],
): FirstViewSignal[] {
  const definitions = new Map(signalDefs.map((definition) => [definition.id, definition]));

  return derivedValues(facts).flatMap(({ id, value }) => {
    const definition = definitions.get(id);
    if (!definition) throw new FirstViewSignalError('missing_signal_def', id);
    if (!definition.atLanding) return [];
    if (!definition.values.includes(value)) {
      throw new FirstViewSignalError('value_outside_signal_def', id, value);
    }
    return [{ id, value, meaning: definition.meaning }];
  });
}

export interface FirstViewSignalVocabulary {
  pageTypes: readonly string[];
  routeTemplates: readonly string[];
  utmSources: readonly string[];
  utmMediums: readonly string[];
  utmCampaigns: readonly string[];
  categoryIds: readonly string[];
  cueSetIds: readonly string[];
  /** From the client's data agreement (ADR-0012); there is no default, so a missing agreement cannot pass as zero. */
  retentionDays: number;
}

const REFERRER_CLASSES = ['search', 'social', 'email', 'direct', 'other'] as const;
const DEVICE_CLASSES = ['desktop', 'mobile', 'tablet'] as const;
const DAY_PARTS = ['night', 'morning', 'afternoon', 'evening'] as const;
const YES_NO = ['yes', 'no'] as const;

function uniqueValues(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function defaultSignalDef(
  id: string,
  family: SignalDef['family'],
  values: readonly string[],
  derivation: string,
  meaning: string,
  retentionDays: number,
): SignalDef {
  return {
    id,
    family,
    atLanding: true,
    values: uniqueValues(values),
    derivation,
    meaning,
    owner: "the client's operator",
    retentionDays,
    consumer: 'the classify call and the replay',
    failureMeasure: "the replay's separation with and without it",
  };
}

export function defaultFirstViewSignalDefs(vocab: FirstViewSignalVocabulary): SignalDef[] {
  const campaignValues = (values: readonly string[]) => uniqueValues([...values, 'other', 'none']);
  const definitions = [
    defaultSignalDef('page_type', 'request', vocab.pageTypes, 'The route manifest.', 'The page type on which the visit began.', vocab.retentionDays),
    defaultSignalDef('route_template', 'request', vocab.routeTemplates, 'The landing URL, without query values.', 'The landing URL reduced to its configured route template.', vocab.retentionDays),
    defaultSignalDef('referrer_class', 'external', REFERRER_CLASSES, 'The referrer, matched to configured classes.', 'The configured class of the landing referrer.', vocab.retentionDays),
    defaultSignalDef('utm_source', 'external', campaignValues(vocab.utmSources), "The landing URL's UTM source parameter.", 'The allow-listed campaign source on the landing URL.', vocab.retentionDays),
    defaultSignalDef('utm_medium', 'external', campaignValues(vocab.utmMediums), "The landing URL's UTM medium parameter.", 'The allow-listed campaign medium on the landing URL.', vocab.retentionDays),
    defaultSignalDef('utm_campaign', 'external', campaignValues(vocab.utmCampaigns), "The landing URL's UTM campaign parameter.", 'The allow-listed campaign name on the landing URL.', vocab.retentionDays),
    defaultSignalDef('device_class', 'request', DEVICE_CLASSES, 'The landing request.', 'The device class for the landing request.', vocab.retentionDays),
    defaultSignalDef('day_part', 'request', DAY_PARTS, "The landing hour in the store's time zone.", "The part of day in the store's time zone when the visit began.", vocab.retentionDays),
    defaultSignalDef('weekday', 'request', WEEKDAYS, "The landing weekday in the store's time zone.", "The day of week in the store's time zone when the visit began.", vocab.retentionDays),
    defaultSignalDef('search_present', 'search', YES_NO, 'Whether a site search happened on the landing view.', 'Whether a site search happened on the landing view.', vocab.retentionDays),
    defaultSignalDef('search_category', 'search', [...vocab.categoryIds, 'none', 'several'], 'The catalog categories matched in the storefront; search text never leaves it.', 'The catalog category matched by a search on the landing view.', vocab.retentionDays),
  ];

  const cueDefinitions = uniqueValues(vocab.cueSetIds)
    .sort()
    .map((cueSetId) => defaultSignalDef(
      `cue_${cueSetId}`,
      'search',
      YES_NO,
      `Whether the landing search matched the configured ${cueSetId} cue set; search text never leaves the storefront.`,
      `Whether a word from the ${cueSetId} cue set appeared in a search on the landing view.`,
      vocab.retentionDays,
    ));

  return [...definitions, ...cueDefinitions];
}
