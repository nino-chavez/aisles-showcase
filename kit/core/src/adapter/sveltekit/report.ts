import type { CandidateId, CopySlotId, CopyVariantId, ZoneId } from '../../contracts/page-manifest.js';

export type RenderFallbackReason =
  | 'invalid_candidate'
  | 'variant_not_approved'
  | 'variant_expired'
  | 'policy_revised'
  | 'barred_tag'
  | 'render_error';

export interface ZoneRenderFact {
  shown: CandidateId | 'none';
  copy: Record<CopySlotId, CopyVariantId>;
  isDefault: boolean;
  renderFallback: RenderFallbackReason | null;
}

export interface RenderReportCollector {
  record(zoneId: ZoneId, fact: ZoneRenderFact): void;
  zones(): Record<ZoneId, ZoneRenderFact>;
}

export function createRenderReportCollector(): RenderReportCollector {
  const facts = new Map<ZoneId, ZoneRenderFact>();

  return {
    record(zoneId, fact) {
      facts.set(zoneId, {
        ...fact,
        copy: { ...fact.copy },
      });
    },
    zones() {
      return Object.fromEntries(facts.entries());
    },
  };
}
