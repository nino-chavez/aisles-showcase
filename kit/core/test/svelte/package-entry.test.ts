import { describe, expect, it } from 'vitest';

import {
  Zone,
  createAislesHandle,
  createComponentRegistry,
  createRenderReportCollector,
  orderedProductIds,
  setAislesContext,
} from 'aisles-core/sveltekit';

describe('SvelteKit package entry', () => {
  it('exports the wrapper, context, registry, collector, ordering helper and handle helper', () => {
    expect(Zone).toBeTypeOf('function');
    expect(createAislesHandle).toBeTypeOf('function');
    expect(createComponentRegistry).toBeTypeOf('function');
    expect(createRenderReportCollector).toBeTypeOf('function');
    expect(setAislesContext).toBeTypeOf('function');
    expect(orderedProductIds).toBeTypeOf('function');
  });
});
