import type { BrandPresentation } from './types.js';
import { kibblePresentation } from './kibble/presentation.js';
import { kettlewickPresentation } from './kettlewick/presentation.js';
import { openhourPresentation } from './openhour/presentation.js';

const presentations = new Map<string, BrandPresentation>([['kibble', kibblePresentation], ['kettlewick', kettlewickPresentation], ['openhour', openhourPresentation]]);

export function getBrandPresentation(id: string): BrandPresentation | undefined {
	return presentations.get(id);
}
