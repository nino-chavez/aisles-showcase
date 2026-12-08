// Exports the current fictional Kibble inputs for the operator's immutable input upload.
// Usage: npx tsx scripts/export-inputs.mts <out-dir> <approvedCopySet>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { kibbleCopyVariants, kibblePageManifest } from '../fixtures/reference/kibble/index.js';
import { ApprovedCopySetSchema } from '../src/contracts/copy-variant-and-approved-asset.js';

const [outDir, approvedCopySet] = process.argv.slice(2);
if (!outDir || !approvedCopySet) throw new Error('usage: export-inputs.mts <out-dir> <approvedCopySet>');

const copySet = ApprovedCopySetSchema.parse({
  clientId: kibblePageManifest.clientId,
  approvedCopySet,
  // An approved copy set carries only approved variants (04 §3); retired ones stay in the fixture for the record.
  variants: kibbleCopyVariants.filter((variant) => variant.status === 'approved'),
});

mkdirSync(outDir, { recursive: true });
const manifestPath = join(outDir, `${kibblePageManifest.manifestVersion}.json`);
const copySetPath = join(outDir, `${copySet.approvedCopySet}.json`);
writeFileSync(manifestPath, `${JSON.stringify(kibblePageManifest, null, 2)}\n`);
writeFileSync(copySetPath, `${JSON.stringify(copySet, null, 2)}\n`);
console.log(JSON.stringify({ manifest: manifestPath, copySet: copySetPath }));
