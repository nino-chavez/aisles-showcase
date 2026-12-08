// Compiles a reference store's draft table from its current fixtures through the live Jev provider, for the
// review → validate:rendered → upload-draft → publish cycle (memory: project-aisles-release-procedure).
// Usage: TS_KEY=$(op read 'op://<vault>/<item>/credential') \
//          npx tsx scripts/compile-draft.mts <kibble|kettlewick|openhour> <tableVersion> <approvedCopySet> <out.json> [asOf]
//
// Before compiling, check the fixture manifest and copy set still match the stored objects of the same version: the
// table records only their names. After compiling, diff `.rows` against the live table, since the provider can choose
// different copy between compiles.
import { writeFileSync } from 'node:fs';

import { compileDraft, createMemoryBucket, jevProvider } from '../src/index.js';
import type { BrandConfig } from '../src/contracts/brand-config.js';
import type { CopyVariant } from '../src/contracts/copy-variant-and-approved-asset.js';
import type { FactId, PageManifest } from '../src/contracts/page-manifest.js';
import * as kettlewick from '../fixtures/reference/kettlewick/index.js';
import * as kibble from '../fixtures/reference/kibble/index.js';
import * as openhour from '../fixtures/reference/openhour/index.js';

type Inputs = { manifest: PageManifest; brandConfig: BrandConfig; copyVariants: CopyVariant[]; declaredFacts: FactId[] };
const brands: Record<string, Inputs> = {
  kibble: { manifest: kibble.kibblePageManifest, brandConfig: kibble.kibbleBrandConfig, copyVariants: kibble.kibbleCopyVariants, declaredFacts: kibble.kibbleDeclaredFacts },
  kettlewick: { manifest: kettlewick.kettlewickPageManifest, brandConfig: kettlewick.kettlewickBrandConfig, copyVariants: kettlewick.kettlewickCopyVariants, declaredFacts: kettlewick.kettlewickDeclaredFacts },
  openhour: { manifest: openhour.openhourPageManifest, brandConfig: openhour.openhourBrandConfig, copyVariants: openhour.openhourCopyVariants, declaredFacts: openhour.openhourDeclaredFacts },
};

// The provider budget and timeout every live draft has been compiled with since kibble-draft-5.
const BUDGET_UNITS = 20;
const TIMEOUT_MS = 15_000;
const CATALOG_SNAPSHOT = 'synthetic-catalog-1';

const [brand, tableVersion, approvedCopySet, outPath, asOf = new Date().toISOString().slice(0, 10)] = process.argv.slice(2);
const usage = 'usage: compile-draft.mts <kibble|kettlewick|openhour> <tableVersion> <approvedCopySet> <out.json> [asOf]';
if (!brand || !tableVersion || !approvedCopySet || !outPath) throw new Error(usage);
const inputs = brands[brand];
if (!inputs) throw new Error(`unknown brand ${brand}; ${usage}`);
if (!process.env.TS_KEY) throw new Error('TS_KEY is required (op://<vault>/<item>/credential)');

const models = new Set<string>();
let units = 0;
const started = Date.now();
const result = await compileDraft({
  ...inputs,
  provider: jevProvider({ apiKey: process.env.TS_KEY, onResponse: (response) => { models.add(response.model); } }),
  budget: { reserve: async (n: number) => { units += n; return units <= BUDGET_UNITS; } },
  timeoutMs: TIMEOUT_MS,
  bucket: createMemoryBucket(),
  route: { clientId: inputs.brandConfig.clientId },
  tableVersion,
  catalogSnapshot: CATALOG_SNAPSHOT,
  approvedCopySet,
  asOf,
});

const summary = { ok: result.ok, ms: Date.now() - started, units, models: [...models] };
if (!result.ok) {
  console.log(JSON.stringify({ ...summary, stage: result.stage, reason: result.reason }));
  process.exit(1);
}
writeFileSync(outPath, `${JSON.stringify(result.draft, null, 2)}\n`);
console.log(JSON.stringify({ ...summary, out: outPath, tableVersion, builtFrom: result.draft.builtFrom }));
