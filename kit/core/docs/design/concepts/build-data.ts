import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { compileDraft } from '../../../src/compile/draft.js';
import { hashLayoutTable } from '../../../src/compile/assemble.js';
import type { BrandConfig } from '../../../src/contracts/brand-config.js';
import type { CopyVariant } from '../../../src/contracts/copy-variant-and-approved-asset.js';
import type { DecisionProvider } from '../../../src/contracts/decision-provider.js';
import type { LayoutTable } from '../../../src/contracts/layout-table-and-pointer.js';
import type { PageManifest } from '../../../src/contracts/page-manifest.js';
import { createMemoryBucket } from '../../../src/store/bucket.js';
import { diffDrafts } from '../../../src/compile/diff.js';

const here = resolve(import.meta.dirname);
const data = (name: string) => resolve(here, 'data', name);

async function writeJson(name: string, value: unknown): Promise<void> {
  await writeFile(data(name), `${JSON.stringify(value, null, 2)}\n`);
}

const provider: DecisionProvider = {
  id: 'synthetic-review-provider',
  version: '1',
  classify: async () => ({ state: 'exploring', probabilities: { exploring: 1 }, certainty: 1 }),
  choose: async (questions) => questions.map((question) => ({
    id: question.id,
    choice: question.options.at(-1)!.id,
    probabilities: Object.fromEntries(question.options.map((option) => [option.id, option.id === question.options.at(-1)!.id ? 1 : 0])),
  })),
  score: async (questions) => questions.map((question) => ({
    id: question.id,
    level: question.levels.at(-1)!,
    probabilities: {},
  })),
};

function denseInputs(): { manifest: PageManifest; brandConfig: BrandConfig; copyVariants: CopyVariant[] } {
  const states = ['exploring', 'comparing', 'deciding', 'hesitating', 'unclear'];
  const pageTypes = Array.from({ length: 8 }, (_, pageIndex) => {
    const id = `page-${pageIndex + 1}`;
    const zones = Array.from({ length: 6 }, (_, zoneIndex) => {
      const zoneId = `zone-${zoneIndex + 1}`;
      return {
        id: zoneId,
        freedom: 'wide' as const,
        default: `${id}-${zoneId}-a`,
        candidates: [`${id}-${zoneId}-a`, `${id}-${zoneId}-b`],
      };
    });
    return { id, freedom: 'wide' as const, maxZones: 6, zones };
  });
  const candidates = Object.fromEntries(pageTypes.flatMap((page) => page.zones.flatMap((zone) => [
    [`${page.id}-${zone.id}-a`, { id: `${page.id}-${zone.id}-a`, component: 'block', bind: {}, tags: [], description: `Synthetic ${page.id} ${zone.id} option A` }],
    [`${page.id}-${zone.id}-b`, { id: `${page.id}-${zone.id}-b`, component: 'block', bind: {}, tags: [], description: `Synthetic ${page.id} ${zone.id} option B` }],
  ])));
  const capabilities = ['choose_candidate', 'order_zones'] as const;
  return {
    manifest: {
      clientId: 'dense-client', manifestVersion: 'dense-manifest-1', routeManifest: [], pageTypes,
      components: { block: { id: 'block', component: 'SyntheticBlock', props: {}, tags: [], accessibility: { checkedAt: '2026-09-27', result: 'pass' } } },
      candidates, commerceFields: [],
    },
    brandConfig: {
      clientId: 'dense-client', configVersion: 'dense-config-1',
      intentStates: states.map((id) => ({ id, label: id[0]!.toUpperCase() + id.slice(1), testSentence: `A synthetic ${id} shopper.` , ...(id === 'unclear' ? { unclearRowIsDefault: true } : {}) })),
      unclearBelow: 0.5, signals: [], cueSets: [], barredTags: Object.fromEntries(states.map((state) => [state, []])),
      policy: {
        agencyMaximum: { freedom: 'wide', capabilities: [...capabilities] }, client: { freedom: 'wide', capabilities: [...capabilities] },
        pageTypes: Object.fromEntries(pageTypes.map((page) => [page.id, { freedom: 'wide', capabilities: [...capabilities] }])),
        zones: Object.fromEntries(pageTypes.flatMap((page) => page.zones.map((zone) => [`${page.id}.${zone.id}`, { freedom: 'wide', capabilities: [...capabilities] }]))),
      },
      consent: { required: false, source: { kind: 'cookie' } },
      measurement: { holdoutShare: 0, saltRef: 'synthetic', conversionWindowDays: 7, refundWindowDays: 30, horizon: '2026-12-31', plannedZoneTests: 0 }, policies: [],
    },
    copyVariants: [],
  };
}

async function compileDense(): Promise<LayoutTable> {
  const input = denseInputs();
  const result = await compileDraft({
    ...input, provider, budget: { reserve: async () => true }, timeoutMs: 100, bucket: createMemoryBucket(), route: { clientId: 'dense-client' },
    tableVersion: 'dense-client-synthetic-1', catalogSnapshot: 'synthetic-catalog-1', approvedCopySet: 'synthetic-copy-1', asOf: '2026-09-27',
  });
  if (!result.ok) throw new Error(`dense compile failed at ${result.stage}: ${JSON.stringify(result.reason)}`);
  return result.draft;
}

async function compileFailure(): Promise<unknown> {
  const input = denseInputs();
  const invalidManifest = structuredClone(input.manifest) as PageManifest;
  invalidManifest.pageTypes[0]!.zones[0]!.candidates = ['missing-candidate'];
  const result = await compileDraft({
    ...input, manifest: invalidManifest, provider, budget: { reserve: async () => true }, timeoutMs: 100, bucket: createMemoryBucket(), route: { clientId: 'dense-client' },
    tableVersion: 'failure', catalogSnapshot: 'synthetic-catalog-1', approvedCopySet: 'synthetic-copy-1', asOf: '2026-09-27',
  });
  if (result.ok) throw new Error('failure fixture unexpectedly compiled');
  return result;
}

function draftTwo(draftOne: LayoutTable): LayoutTable {
  const next = structuredClone(draftOne);
  next.tableVersion = 'kibble-draft-2-synthetic';
  next.builtFrom.approvedCopySet = 'synthetic-copy-2-expired-variant';
  next.rows.home.exploring.zones['catalog-entry']!.show = 'home-catalog-grid-two-column';
  next.rows['category-listing'].comparing.zones['marketing-block']!.show = 'category-marketing-routine-builder';
  const expiredCopy = next.rows.home.hesitating.zones.hero!.copy!.headline!;
  expiredCopy.show = 'home-hero-headline-visit-fast-path';
  expiredCopy.reason = 'approved copy variant expired; provider choice';
  next.rows['product-detail'].deciding.zones['marketing-block']!.show = 'none';
  next.rows['product-detail'].deciding.zones['marketing-block']!.reason = 'approved copy variant expired; hidden for this shopper';
  const { contentHash: _previousHash, ...withoutHash } = next;
  next.contentHash = hashLayoutTable(withoutHash);
  return next;
}

async function main(): Promise<void> {
  const draftOne = JSON.parse(await readFile(data('kibble-draft-1.json'), 'utf8')) as LayoutTable;
  const draftTwoResult = draftTwo(draftOne);
  const difference = diffDrafts(draftOne, draftTwoResult);
  const totalCells = Object.values(draftTwoResult.rows).reduce((count, states) => count + Object.keys(states).length, 0);
  const changedCells = new Set([
    ...difference.zones.map((change) => `${change.pageTypeId}::${change.stateId}`),
    ...difference.copy.map((change) => `${change.pageTypeId}::${change.stateId}`),
  ]).size;
  await writeJson('kibble-draft-2.synthetic.json', draftTwoResult);
  await writeJson('dense-client.synthetic.json', await compileDense());
  await writeJson('diff-2-vs-1.json', { ...difference, summary: { changedCells, totalCells } });
  await writeJson('failure.json', await compileFailure());
}

await main();
