import { getContext, setContext } from 'svelte';

import type { RequestDecision } from '../request-decision.js';
import type { BrandConfig } from '../../contracts/brand-config.js';
import type { ApprovedAsset, CopyVariant } from '../../contracts/copy-variant-and-approved-asset.js';
import type { LayoutTable, Pointer } from '../../contracts/layout-table-and-pointer.js';
import type { FactId, PageManifest } from '../../contracts/page-manifest.js';
import type { ComponentRegistry } from './registry.js';
import type { RenderReportCollector } from './report.js';

const AISLES_CONTEXT = Symbol.for('aisles-context');

export interface AislesContext {
  decision: RequestDecision;
  pageType: string;
  table: LayoutTable | null;
  pointer: Pointer;
  manifest: PageManifest;
  brandConfig: BrandConfig;
  copyVariants: readonly CopyVariant[];
  approvedAssets: readonly ApprovedAsset[];
  registry: ComponentRegistry;
  report: RenderReportCollector;
  copyContext: {
    declaredFacts: readonly FactId[];
    facts: Readonly<Partial<Record<FactId, number>>>;
    categoryTitle?: string;
  };
  now(): Date;
}

export type AislesContextInput = Omit<AislesContext, 'now' | 'copyContext'> & {
  now?: () => Date;
  copyContext?: AislesContext['copyContext'];
};

export function setAislesContext(input: AislesContextInput): AislesContext {
  const context: AislesContext = {
    ...input,
    copyContext: input.copyContext ?? { declaredFacts: [], facts: {} },
    now: input.now ?? (() => new Date()),
  };
  setContext(AISLES_CONTEXT, context);
  return context;
}

export function getAislesContext(): AislesContext | undefined {
  return getContext<AislesContext | undefined>(AISLES_CONTEXT);
}
