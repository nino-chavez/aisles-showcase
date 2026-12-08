import { createHash } from 'node:crypto';

import { canonicalSerialize } from './canonical-serialization.js';
import type { BrandConfig } from '../contracts/brand-config.js';
import type { CopyVariant } from '../contracts/copy-variant-and-approved-asset.js';
import type { LayoutTable, LayoutTableDraft, TableRow, TableZone, ZoneTestDef } from '../contracts/layout-table-and-pointer.js';
import { CompileZoneTestsSchema } from './zone-tests.js';
import type { PageManifest, Zone } from '../contracts/page-manifest.js';
import type { FactId } from '../contracts/page-manifest.js';
import { validateDraftTable, type StructuralValidationIssue } from '../validation/structural.js';
import type { CompileAnswers } from './ask.js';
import type { EffectiveZonePolicy } from './policy.js';
import type { CompileQuestions } from './questions.js';
import { productOrderingStateIds, productScoreQuestionId } from './questions.js';
import type { ProductFacts } from '../contracts/commerce-connector.js';

export interface AssembleInput {
  manifest: PageManifest;
  brandConfig: BrandConfig;
  policies: EffectiveZonePolicy[];
  questions: CompileQuestions;
  answers: CompileAnswers;
  tableVersion: string;
  catalogSnapshot: string;
  approvedCopySet: string;
  provider: { id: string; version: string };
  zoneTests?: ZoneTestDef[];
  products?: ProductFacts[];
}

export interface SealInput {
  manifest: PageManifest;
  brandConfig: BrandConfig;
  copyVariants: CopyVariant[];
  asOf: string;
  declaredFacts?: FactId[];
  products?: ProductFacts[];
  catalogSnapshotId?: string;
}

export type SealResult =
  | { ok: true; table: LayoutTable }
  | { ok: false; issues: StructuralValidationIssue[] };

export { canonicalSerialize } from './canonical-serialization.js';

export function hashLayoutTable(table: Omit<LayoutTable, 'contentHash'>): string {
  return createHash('sha256').update(canonicalSerialize(table)).digest('hex');
}

function policyForState(
  policies: readonly EffectiveZonePolicy[],
  pageTypeId: string,
  zoneId: string,
  stateId: string,
): EffectiveZonePolicy | undefined {
  return policies.find((policy) =>
    policy.pageTypeId === pageTypeId
    && policy.zoneId === zoneId
    && policy.stateId === stateId,
  ) ?? policies.find((policy) =>
    policy.pageTypeId === pageTypeId
    && policy.zoneId === zoneId
    && policy.stateId === undefined,
  );
}

function requiredAnswer<Value>(values: ReadonlyMap<string, Value>, id: string, kind: string): Value {
  const value = values.get(id);
  if (value === undefined) throw new Error(`missing ${kind} answer for "${id}"`);
  return value;
}

function assembleZone(
  pageTypeId: string,
  stateId: string,
  zone: Zone,
  policy: EffectiveZonePolicy,
  questions: CompileQuestions,
  candidateAnswers: ReadonlyMap<string, string>,
  copyAnswers: ReadonlyMap<string, string>,
): TableZone {
  const candidateId = `${pageTypeId}.${zone.id}.${stateId}`;
  const candidateQuestion = questions.candidates.find((question) => question.id === candidateId);
  const offered = candidateQuestion
    ? candidateQuestion.options.map((option) => option.id)
    : [...policy.allowedCandidates];
  const pinned = offered.length === 1;
  const show = candidateQuestion
    ? requiredAnswer(candidateAnswers, candidateId, 'candidate')
    : offered[0] ?? zone.default;
  const copy = Object.fromEntries((zone.copySlots ?? []).map((slot) => {
    const copyId = `${pageTypeId}.${zone.id}.${slot.id}.${stateId}`;
    const copyQuestion = questions.copy.find((question) => question.id === copyId);
    const copyOffered = copyQuestion
      ? copyQuestion.options.map((option) => option.id)
      : [...(policy.allowedCopyVariants[slot.id] ?? [])];
    return [slot.id, {
      offered: copyOffered,
      show: copyQuestion
        ? requiredAnswer(copyAnswers, copyId, 'copy')
        : copyOffered[0] ?? slot.default,
      ...(copyOffered.length === 1 ? { pinned: true } : {}),
      reason: copyOffered.length === 1
        ? 'pinned'
        : copyOffered.length === 0
          ? 'default: no eligible option'
          : 'provider choice',
    }];
  }));

  return {
    offered,
    show,
    ...(Object.keys(copy).length > 0 ? { copy } : {}),
    ...(pinned ? { pinned: true } : {}),
    reason: pinned ? 'pinned' : offered.length === 0 ? 'default: no eligible option' : 'provider choice',
  };
}

export function assemble({
  manifest,
  brandConfig,
  policies,
  questions,
  answers,
  tableVersion,
  catalogSnapshot,
  approvedCopySet,
  provider,
  zoneTests,
  products,
}: AssembleInput): LayoutTableDraft {
  const candidateAnswers = new Map(answers.candidates.map((answer) => [answer.id, answer.choice]));
  const copyAnswers = new Map(answers.copy.map((answer) => [answer.id, answer.choice]));
  const scoreAnswers = new Map(answers.scores.map((answer) => [answer.id, answer.level]));
  const rows: LayoutTable['rows'] = {};
  const orderedStateIds = productOrderingStateIds(manifest, brandConfig, policies);
  if (orderedStateIds.length > 0 && products === undefined) throw new Error('product ordering requires frozen catalog facts');

  for (const pageType of manifest.pageTypes) {
    rows[pageType.id] = {};
    for (const state of brandConfig.intentStates) {
      const row: TableRow = { zones: {} };
      for (const zone of pageType.zones) {
        const policy = policyForState(policies, pageType.id, zone.id, state.id);
        if (!policy) throw new Error(`missing effective policy for "${pageType.id}.${zone.id}.${state.id}"`);
        row.zones[zone.id] = assembleZone(
          pageType.id,
          state.id,
          zone,
          policy,
          questions,
          candidateAnswers,
          copyAnswers,
        );
      }

      if (pageType.freedom === 'wide') {
        // 04-contracts.md, "Zone order on wide pages" (the owner, 2026-09-27): required zones are always kept and
        // keep their manifest positions. Every other zone is ranked, scored zones by relevance first (ties in
        // manifest order), then unscored zones in manifest order, and the ranking fills the remaining positions
        // until maxZones is reached; the rest are left out of `order`.
        const requiredZoneIds = new Set(pageType.requiredZones ?? []);
        const scoreForZone = (zone: Zone) => {
          const questionId = `${pageType.id}.${zone.id}.${state.id}.order`;
          const question = questions.scores.find((candidate) => candidate.id === questionId);
          if (question === undefined) return undefined;
          // A zone that was asked must have a valid answer, as candidate and copy answers must.
          const level = requiredAnswer(scoreAnswers, questionId, 'score');
          const relevance = question.levels.indexOf(level);
          if (relevance < 0) throw new Error(`score answer "${level}" is not a level of "${questionId}"`);
          return relevance;
        };
        const isVisible = (zone: Zone) => row.zones[zone.id]?.show !== 'none';
        const requiredVisibleCount = pageType.zones.filter((zone) => requiredZoneIds.has(zone.id) && isVisible(zone)).length;
        const ranked = pageType.zones
          .map((zone, manifestIndex) => ({ zone, manifestIndex, relevance: scoreForZone(zone) }))
          .filter((entry) => !requiredZoneIds.has(entry.zone.id))
          .sort((left, right) => {
            const leftRank = left.relevance ?? Number.POSITIVE_INFINITY;
            const rightRank = right.relevance ?? Number.POSITIVE_INFINITY;
            return leftRank - rightRank || left.manifestIndex - right.manifestIndex;
          });
        // Selection must keep the page's own rules (04 §1, per page): a kept candidate's `requires` partner stays on
        // the page, and no two kept candidates exclude each other. A zone is kept together with the zones holding its
        // required candidates, or not at all.
        const shownBy = new Map<string, string>();
        for (const zone of pageType.zones) {
          const show = row.zones[zone.id]?.show;
          if (show !== undefined && show !== 'none') shownBy.set(show, zone.id);
        }
        const kept = new Set<string>(pageType.zones.filter((zone) => requiredZoneIds.has(zone.id)).map((zone) => zone.id));
        const keptCandidates = () => new Set([...kept].map((zoneId) => row.zones[zoneId]?.show).filter((show): show is string => show !== undefined && show !== 'none'));
        const closure = (zoneId: string): Set<string> | undefined => {
          const needed = new Set<string>([zoneId]);
          const queue = [zoneId];
          while (queue.length > 0) {
            const show = row.zones[queue.shift()!]?.show;
            if (show === undefined || show === 'none') continue;
            for (const [candidate, partner] of pageType.requires ?? []) {
              if (candidate !== show) continue;
              const partnerZone = shownBy.get(partner);
              if (partnerZone === undefined) return undefined;
              if (!needed.has(partnerZone) && !kept.has(partnerZone)) {
                needed.add(partnerZone);
                queue.push(partnerZone);
              }
            }
          }
          return needed;
        };
        const conflicts = (zoneIds: Set<string>) => {
          const shown = new Set([...keptCandidates(), ...[...zoneIds].map((zoneId) => row.zones[zoneId]?.show).filter((show): show is string => show !== undefined && show !== 'none')]);
          return (pageType.excludes ?? []).some(([left, right]) => shown.has(left) && shown.has(right));
        };
        let capacity = Math.max(0, (pageType.maxZones ?? pageType.zones.length) - requiredVisibleCount);
        for (const requiredZoneId of [...kept]) {
          const needed = closure(requiredZoneId);
          for (const zoneId of needed ?? []) {
            if (!kept.has(zoneId)) {
              kept.add(zoneId);
              if (isVisible(pageType.zones.find((zone) => zone.id === zoneId)!)) capacity -= 1;
            }
          }
        }
        const selected: string[] = [];
        for (const { zone } of ranked) {
          if (kept.has(zone.id)) {
            selected.push(zone.id);
            continue;
          }
          if (!isVisible(zone)) {
            selected.push(zone.id);
            kept.add(zone.id);
            continue;
          }
          const needed = closure(zone.id);
          if (needed === undefined) continue;
          const added = [...needed].filter((zoneId) => !kept.has(zoneId));
          const cost = added.filter((zoneId) => isVisible(pageType.zones.find((candidate) => candidate.id === zoneId)!)).length;
          if (cost > capacity || conflicts(new Set(added))) continue;
          for (const zoneId of added) kept.add(zoneId);
          capacity -= cost;
          selected.push(zone.id);
        }
        // Partners pulled in by a dependency are placed after the zones that needed them, in ranking order.
        for (const { zone } of ranked) {
          if (kept.has(zone.id) && !selected.includes(zone.id)) selected.push(zone.id);
        }
        let nextSelected = 0;
        row.order = pageType.zones.flatMap((zone) => {
          if (requiredZoneIds.has(zone.id)) return [zone.id];
          const zoneId = selected[nextSelected];
          nextSelected += 1;
          return zoneId === undefined ? [] : [zoneId];
        });
      }
      rows[pageType.id]![state.id] = row;
    }
  }

  const productOrder: LayoutTable['productOrder'] = {};
  if (orderedStateIds.length > 0) {
    const categories = new Map<string, { product: ProductFacts; catalogIndex: number }[]>();
    for (const [catalogIndex, product] of products!.entries()) {
      for (const categoryId of product.categories) {
        const entries = categories.get(categoryId) ?? [];
        entries.push({ product, catalogIndex });
        categories.set(categoryId, entries);
      }
    }
    for (const [categoryId, entries] of categories) {
      productOrder[categoryId] = {};
      for (const state of brandConfig.intentStates.filter(({ id }) => orderedStateIds.includes(id))) {
        productOrder[categoryId]![state.id] = entries
          .map(({ product, catalogIndex }) => {
            const questionId = productScoreQuestionId(categoryId, product.id, state.id);
            const question = questions.scores.find((candidate) => candidate.id === questionId);
            if (!question) throw new Error(`missing product score question for "${product.id}" in "${categoryId}" and "${state.id}"`);
            const level = requiredAnswer(scoreAnswers, questionId, 'score');
            const relevance = question.levels.indexOf(level);
            if (relevance < 0) throw new Error(`score answer "${level}" is not a level of "${questionId}"`);
            return { productId: product.id, catalogIndex, relevance };
          })
          .sort((left, right) => left.relevance - right.relevance || left.catalogIndex - right.catalogIndex)
          .map(({ productId }) => productId);
      }
    }
  }

  return {
    clientId: manifest.clientId,
    tableVersion,
    builtFrom: {
      manifestVersion: manifest.manifestVersion,
      configVersion: brandConfig.configVersion,
      catalogSnapshot,
      provider,
      approvedCopySet,
    },
    review: null,
    rows,
    productOrder,
    zoneTests: CompileZoneTestsSchema.parse(zoneTests ?? []),
  };
}

export function validateAndSeal(draft: LayoutTableDraft, input: SealInput): SealResult {
  const validation = validateDraftTable({
    table: draft,
    manifest: input.manifest,
    brandConfig: input.brandConfig,
    copyVariants: input.copyVariants,
    asOf: input.asOf,
    declaredFacts: input.declaredFacts,
    products: input.products,
    catalogSnapshotId: input.catalogSnapshotId,
  });
  if (!validation.ok) return { ok: false, issues: validation.issues };

  const tableWithoutHash: Omit<LayoutTable, 'contentHash'> = {
    ...draft,
    validation: {
      // 04-contracts.md:293-294 fixes the structural report's R2 key.
      structural: {
        passedAt: input.asOf,
        reportRef: `clients/${draft.clientId}/reports/${draft.tableVersion}/structural.json`,
      },
      rendered: null,
    },
  };
  return {
    ok: true,
    table: { ...tableWithoutHash, contentHash: hashLayoutTable(tableWithoutHash) },
  };
}
