// Kibble & Co. is a fictional brand. The reference storefront's inputs, exported for the console and
// other sibling repos until they move to the storefront repository (06-build-plan slice 3).
import type { FactId } from '../../../src/contracts/page-manifest.js';

export { kibblePageManifest } from './manifest.js';
export { kibbleBrandConfig } from './brand-config.js';
export { kibbleCopyVariants } from './copy-variants.js';

// The owner, 2026-09-27: the adapter declares every fact consumed by
// the fixture's closed computed copy and conditional region.
export const kibbleDeclaredFacts = ['result-count', 'search-result-count'] satisfies FactId[];
