import { ask } from '../../src/compile/ask.js';
import { assemble, validateAndSeal } from '../../src/compile/assemble.js';
import { compilePolicy } from '../../src/compile/policy.js';
import { buildQuestions } from '../../src/compile/questions.js';
import { BrandConfigSchema } from '../../src/contracts/brand-config.js';
import { CopyVariantSchema } from '../../src/contracts/copy-variant-and-approved-asset.js';
import type { DecisionProvider } from '../../src/contracts/decision-provider.js';
import { PageManifestSchema } from '../../src/contracts/page-manifest.js';

export function compileInputs() {
  const candidates = Object.fromEntries([
    ['hero-a', 'Synthetic hero A'],
    ['hero-b', 'Synthetic hero B'],
    ['pinned-a', 'Synthetic pinned block'],
    ['support-a', 'Synthetic support A'],
    ['support-b', 'Synthetic support B'],
  ].map(([id, description]) => [id, { id, component: 'block', bind: {}, tags: [], description }]));
  const manifest = {
    clientId: 'synthetic-client',
    manifestVersion: 'manifest-1',
    routeManifest: [],
    pageTypes: [{
      id: 'home',
      freedom: 'wide',
      requiredZones: ['pinned'],
      maxZones: 2,
      zones: [
        { id: 'hero', freedom: 'wide', default: 'hero-a', candidates: ['hero-a', 'hero-b'], copySlots: [{ id: 'headline', default: 'copy-a' }] },
        { id: 'pinned', freedom: 'wide', default: 'pinned-a', candidates: ['pinned-a'] },
        { id: 'support', freedom: 'wide', default: 'support-a', candidates: ['support-a', 'support-b'] },
        { id: 'empty', freedom: 'wide', default: 'none', candidates: [] },
      ],
    }],
    components: {
      block: { id: 'block', component: 'SyntheticBlock', props: {}, tags: [], accessibility: { checkedAt: '2026-09-26', result: 'pass' } },
    },
    candidates,
    commerceFields: [],
  };
  const brandConfig = {
    clientId: 'synthetic-client',
    configVersion: 'config-1',
    intentStates: [{ id: 'focused', label: 'Focused', testSentence: 'A synthetic focused visit.' }],
    unclearBelow: 0.5,
    signals: [],
    cueSets: [],
    landing: {
      timeZone: 'UTC', routes: [], referrerClasses: [],
      utmAllow: { source: [], medium: [], campaign: [] }, searchCategories: [],
    },
    barredTags: { focused: [] },
    policy: {
      agencyMaximum: { freedom: 'wide', capabilities: ['choose_candidate', 'choose_copy_variant', 'order_zones'] },
      client: { freedom: 'wide', capabilities: ['choose_candidate', 'choose_copy_variant', 'order_zones'] },
      pageTypes: { home: { freedom: 'wide', capabilities: ['choose_candidate', 'choose_copy_variant', 'order_zones'] } },
      zones: {
        'home.hero': { freedom: 'wide', capabilities: ['choose_candidate', 'choose_copy_variant'] },
        'home.pinned': { freedom: 'wide', capabilities: ['choose_candidate'] },
        'home.support': { freedom: 'wide', capabilities: ['choose_candidate'] },
        'home.empty': { freedom: 'wide', capabilities: ['choose_candidate'] },
      },
    },
    consent: { required: false, source: { kind: 'cookie' } },
    measurement: { holdoutShare: 0.1, saltRef: 'synthetic-salt', conversionWindowDays: 7, refundWindowDays: 30, horizon: '2026-12-31', plannedZoneTests: 0 },
    policies: [],
  };
  const copyVariants = ['copy-a', 'copy-b'].map((id) => ({
    id,
    clientId: 'synthetic-client',
    slot: { pageType: 'home', zoneId: 'hero', slotId: 'headline' },
    locale: 'en-US',
    text: `Synthetic ${id}`,
    tags: [],
    dependsOn: [],
    status: 'approved',
    drafted: { by: 'synthetic-operator', at: '2026-09-25' },
    approval: { by: 'synthetic-merchant', at: '2026-09-26', reviewBy: '2026-12-31' },
  }));
  return {
    manifest: PageManifestSchema.parse(manifest),
    brandConfig: BrandConfigSchema.parse(brandConfig),
    copyVariants: CopyVariantSchema.array().parse(copyVariants),
  };
}

export const compileProvider: DecisionProvider = {
  id: 'synthetic-provider',
  version: 'provider-1',
  classify: async () => ({ state: 'focused', probabilities: { focused: 1 }, certainty: 1 }),
  choose: async (questions) => questions.map((question) => ({
    id: question.id,
    choice: question.options.at(-1)!.id,
    probabilities: Object.fromEntries(question.options.map((option) => [option.id, option === question.options.at(-1) ? 1 : 0])),
  })),
  score: async (questions) => questions.map((question) => ({
    id: question.id,
    level: question.subject === 'support' ? 'most-relevant' : 'least-relevant',
    probabilities: {},
  })),
};

export async function buildSealedTable(tableVersion = 'table-1') {
  const source = compileInputs();
  const compiled = compilePolicy(source);
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.issues));
  const builtQuestions = buildQuestions({ ...source, policies: compiled.policies });
  if (!builtQuestions.ok) throw new Error(JSON.stringify(builtQuestions.issues));
  const asked = await ask({
    provider: compileProvider,
    budget: { reserve: async () => true },
    questions: builtQuestions.questions,
    timeoutMs: 100,
  });
  if (!asked.ok) throw new Error(asked.reason);
  const draft = assemble({
    ...source,
    policies: compiled.policies,
    questions: builtQuestions.questions,
    answers: asked.answers,
    tableVersion,
    catalogSnapshot: 'catalog-1',
    approvedCopySet: 'copy-set-1',
    provider: { id: compileProvider.id, version: compileProvider.version },
  });
  const sealed = validateAndSeal(draft, {
    ...source,
    asOf: '2026-10-01',
  });
  if (!sealed.ok) throw new Error(JSON.stringify(sealed.issues));
  return sealed.table;
}

/** Synthetic mechanics-only catalog; not evidence of product relevance or merchant data. */
export const syntheticCatalog = {
  snapshotId: 'synthetic-reference-catalog',
  products: [
    { id: 'synthetic-product-a', categories: ['synthetic-category'], inStock: true, priceBand: 'mid' as const, attributes: {} },
    { id: 'synthetic-product-b', categories: ['synthetic-category'], inStock: false, priceBand: 'budget' as const, attributes: {} },
  ],
};
