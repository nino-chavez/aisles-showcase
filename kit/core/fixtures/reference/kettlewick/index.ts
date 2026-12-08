import type { FactId } from '../../../src/contracts/page-manifest.js';

export { kettlewickPageManifest } from './manifest.js';
export { kettlewickBrandConfig } from './brand-config.js';
export { kettlewickCopyVariants } from './copy-variants.js';

export const kettlewickDeclaredFacts = ['result-count', 'search-result-count'] satisfies FactId[];
