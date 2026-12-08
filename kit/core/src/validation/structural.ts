import { z } from 'zod';

import { BrandConfigSchema } from '../contracts/brand-config.js';
import { CopyVariantSchema } from '../contracts/copy-variant-and-approved-asset.js';
import { LayoutTableDraftSchema, type TableRow } from '../contracts/layout-table-and-pointer.js';
import { FactIdSchema, PageManifestSchema, type FactId, type PageManifest, type PageType } from '../contracts/page-manifest.js';
import { ProductFactsSchema, type ProductFacts } from '../contracts/commerce-connector.js';
import { compilePolicy } from '../compile/policy.js';
import { productOrderingStateIds } from '../compile/questions.js';

export type StructuralValidationRule =
  | 'schema'
  | 'row-against-manifest'
  | 'row-against-config'
  | 'whole-page'
  | 'copy'
  | 'bars'
  | 'product-order';

export interface StructuralValidationIssue {
  rule: StructuralValidationRule;
  path: (string | number)[];
  message: string;
}

export interface StructuralValidationResult {
  ok: boolean;
  issues: StructuralValidationIssue[];
}

export interface ValidateDraftTableInput {
  table: unknown;
  manifest: unknown;
  brandConfig: unknown;
  copyVariants: unknown;
  asOf: unknown;
  declaredFacts?: unknown;
  products?: unknown;
  catalogSnapshotId?: unknown;
}

const DraftInputSchema = z.object({
  table: LayoutTableDraftSchema,
  manifest: PageManifestSchema,
  brandConfig: BrandConfigSchema,
  copyVariants: z.array(CopyVariantSchema),
  asOf: z.iso.date(),
  // The owner, 2026-09-27: extensions fail closed when the adapter does
  // not declare the facts that their fixed templates and regions consume.
  declaredFacts: z.array(FactIdSchema).optional().default([]),
  products: z.array(ProductFactsSchema).optional(),
  catalogSnapshotId: z.string().min(1).max(256).optional(),
});
// Note: 04-contracts.md §8 names the adapter configuration field `declaredFacts`.

function issuePath(path: PropertyKey[]): (string | number)[] {
  return path.map((part) => typeof part === 'symbol' ? part.description ?? part.toString() : part);
}

function deduplicateIssues(issues: StructuralValidationIssue[]): StructuralValidationIssue[] {
  const seen = new Set<string>();
  return issues.filter((issue) => {
    const key = JSON.stringify([issue.rule, issue.path, issue.message]);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function shownZoneIds(pageType: PageType, row: TableRow): string[] {
  // 04-contracts.md:298-304: wide pages leave zones out through `order`; without
  // `order`, no row zone is left out through it.
  const zoneIds = pageType.freedom === 'wide' && row.order ? row.order : Object.keys(row.zones);
  return [...new Set(zoneIds)].filter((zoneId) => {
    const tableZone = row.zones[zoneId];
    return tableZone !== undefined && tableZone.show !== 'none';
  });
}

function describeLayoutIssue(message: string, armName?: string): string {
  return armName ? `${armName}: ${message}` : message;
}

function validateCandidateBars(
  pageType: PageType,
  row: TableRow,
  candidates: PageManifest['candidates'],
  barredTags: Set<string>,
  path: (string | number)[],
  issues: StructuralValidationIssue[],
  armName?: string,
): void {
  for (const zoneId of shownZoneIds(pageType, row)) {
    const candidateId = row.zones[zoneId]?.show;
    if (!candidateId || candidateId === 'none') {
      continue;
    }
    const barredCandidateTags = candidates[candidateId]?.tags.filter((tag) => barredTags.has(tag)) ?? [];
    if (barredCandidateTags.length > 0) {
      issues.push({
        rule: 'bars',
        path: [...path, 'zones', zoneId, 'show'],
        message: describeLayoutIssue(`shown candidate "${candidateId}" carries barred tag(s): ${barredCandidateTags.join(', ')}`, armName),
      });
    }
  }
}

function validateWholePage(
  pageType: PageType,
  row: TableRow,
  path: (string | number)[],
  issues: StructuralValidationIssue[],
  armName?: string,
): void {
  if (pageType.freedom !== 'medium' && pageType.freedom !== 'wide') {
    return;
  }

  const shownZones = shownZoneIds(pageType, row);
  for (const requiredZone of pageType.requiredZones ?? []) {
    if (!shownZones.includes(requiredZone)) {
      issues.push({
        rule: 'whole-page',
        path: [...path, 'zones', requiredZone],
        message: describeLayoutIssue(`required zone "${requiredZone}" is not shown`, armName),
      });
    }
  }

  const shownCandidates = new Map<string, string>();
  for (const zoneId of shownZones) {
    const candidateId = row.zones[zoneId]?.show;
    if (!candidateId || candidateId === 'none') {
      continue;
    }
    const firstZone = shownCandidates.get(candidateId);
    if (firstZone) {
      issues.push({
        rule: 'whole-page',
        path: [...path, 'zones', zoneId, 'show'],
        message: describeLayoutIssue(`candidate "${candidateId}" is shown in both "${firstZone}" and "${zoneId}"`, armName),
      });
    } else {
      shownCandidates.set(candidateId, zoneId);
    }
  }

  const candidateIds = new Set(shownCandidates.keys());
  for (const [requiredBy, requiredCandidate] of pageType.requires ?? []) {
    if (candidateIds.has(requiredBy) && !candidateIds.has(requiredCandidate)) {
      issues.push({
        rule: 'whole-page',
        path: [...path, 'zones'],
        message: describeLayoutIssue(`candidate "${requiredBy}" requires "${requiredCandidate}" on the page`, armName),
      });
    }
  }
  for (const [candidateA, candidateB] of pageType.excludes ?? []) {
    if (candidateIds.has(candidateA) && candidateIds.has(candidateB)) {
      issues.push({
        rule: 'whole-page',
        path: [...path, 'zones'],
        message: describeLayoutIssue(`candidates "${candidateA}" and "${candidateB}" may not be shown together`, armName),
      });
    }
  }

  if (pageType.maxZones !== undefined && shownZones.length > pageType.maxZones) {
    issues.push({
      rule: 'whole-page',
      path: [...path, 'order'],
      message: describeLayoutIssue(`page shows ${shownZones.length} zones, above maxZones ${pageType.maxZones}`, armName),
    });
  }
}

function stringLeaves(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringLeaves);
  if (value !== null && typeof value === 'object') return Object.values(value).flatMap(stringLeaves);
  return [];
}

function approvedCopyIds(copyVariants: ReturnType<typeof CopyVariantSchema.array>['_output'], asOf: string): Set<string> {
  return new Set(copyVariants
    .filter((variant) => variant.status === 'approved'
      && variant.approval !== null
      && variant.approval.reviewBy >= asOf)
    .map((variant) => variant.id));
}

function validateManifestExtensions(
  manifest: PageManifest,
  copyVariants: ReturnType<typeof CopyVariantSchema.array>['_output'],
  asOf: string,
  declaredFacts: readonly FactId[],
  issues: StructuralValidationIssue[],
): void {
  const approved = approvedCopyIds(copyVariants, asOf);
  const facts = new Set(declaredFacts);
  const requireCopy = (id: string, path: (string | number)[]) => {
    if (!approved.has(id)) {
      issues.push({ rule: 'copy', path, message: `copy variant "${id}" is not approved at asOf` });
    }
  };
  const requireFact = (id: FactId, path: (string | number)[]) => {
    if (!facts.has(id)) {
      // The owner, 2026-09-27: absent declarations never imply runtime availability.
      issues.push({ rule: 'schema', path, message: `fact "${id}" is not declared by the adapter` });
    }
  };

  for (const [recordId, record] of Object.entries(manifest.contentRecords)) {
    for (const leaf of stringLeaves(record.props)) {
      requireCopy(leaf, ['manifest', 'contentRecords', recordId, 'props']);
    }
  }
  for (const [copyId, computation] of Object.entries(manifest.computedCopy)) {
    for (const [partIndex, part] of computation.parts.entries()) {
      const partPath = ['manifest', 'computedCopy', copyId, 'parts', partIndex] as const;
      if ('approved' in part) requireCopy(part.approved, [...partPath, 'approved']);
      if ('fact' in part) requireFact(part.fact, [...partPath, 'fact']);
      if ('inflect' in part) {
        requireFact(part.inflect.fact, [...partPath, 'inflect', 'fact']);
        requireCopy(part.inflect.singular, [...partPath, 'inflect', 'singular']);
        requireCopy(part.inflect.plural, [...partPath, 'inflect', 'plural']);
      }
    }
  }
  for (const pageType of manifest.pageTypes) {
    for (const region of pageType.conditionalRegions ?? []) {
      requireFact(region.fact, ['manifest', 'pageTypes', pageType.id, 'conditionalRegions', region.id, 'fact']);
    }
  }
}

function validateProductOrder(
  productOrder: Record<string, Record<string, string[]>>,
  products: readonly ProductFacts[],
  stateIds: readonly string[],
  issues: StructuralValidationIssue[],
): void {
  const expected = new Map<string, string[]>();
  for (const product of products) {
    for (const category of product.categories) {
      const ids = expected.get(category) ?? [];
      ids.push(product.id);
      expected.set(category, ids);
    }
  }
  for (const category of Object.keys(productOrder)) {
    if (!expected.has(category)) {
      issues.push({ rule: 'product-order', path: ['table', 'productOrder', category], message: `product order category "${category}" is absent from the frozen catalog` });
    }
  }
  for (const [category, expectedIds] of expected) {
    const states = productOrder[category];
    if (!states) {
      issues.push({ rule: 'product-order', path: ['table', 'productOrder', category], message: `catalog category "${category}" has no product order` });
      continue;
    }
    for (const state of Object.keys(states)) {
      if (!stateIds.includes(state)) {
        issues.push({ rule: 'product-order', path: ['table', 'productOrder', category, state], message: `product order state "${state}" is absent from brandConfig.intentStates` });
      }
    }
    for (const state of stateIds) {
      const ids = states[state];
      const path = ['table', 'productOrder', category, state];
      if (!ids || ids.length === 0) {
        issues.push({ rule: 'product-order', path, message: `category "${category}" state "${state}" requires a nonempty product order` });
        continue;
      }
      const seen = new Set<string>();
      for (const [index, id] of ids.entries()) {
        if (seen.has(id)) issues.push({ rule: 'product-order', path: [...path, index], message: `duplicate product "${id}" in product order` });
        if (!expectedIds.includes(id)) issues.push({ rule: 'product-order', path: [...path, index], message: `product "${id}" is not in catalog category "${category}"` });
        seen.add(id);
      }
      for (const id of expectedIds) {
        if (!seen.has(id)) issues.push({ rule: 'product-order', path, message: `catalog product "${id}" is missing from category "${category}" state "${state}"` });
      }
    }
  }
}

export function validateDraftTable(input: ValidateDraftTableInput): StructuralValidationResult {
  const parsed = DraftInputSchema.safeParse(input);
  if (!parsed.success) {
    const issues = deduplicateIssues(parsed.error.issues.map((issue) => ({
      rule: 'schema' as const,
      path: issuePath(issue.path),
      message: issue.message,
    })));
    return {
      ok: false,
      issues,
    };
  }

  const { table, manifest, brandConfig, copyVariants, asOf, declaredFacts, products, catalogSnapshotId } = parsed.data;
  const issues: StructuralValidationIssue[] = [];
  validateManifestExtensions(manifest, copyVariants, asOf, declaredFacts, issues);
  const pageTypes = new Map(manifest.pageTypes.map((pageType) => [pageType.id, pageType]));
  const intentStateIds = new Set(brandConfig.intentStates.map((state) => state.id));
  const policies = new Map(brandConfig.policies.map((policy) => [policy.id, policy]));

  if (table.clientId !== manifest.clientId || table.clientId !== brandConfig.clientId) {
    issues.push({ rule: 'schema', path: ['table', 'clientId'], message: 'table, manifest, and brand configuration must have the same client identity' });
  }
  if (table.builtFrom.manifestVersion !== manifest.manifestVersion) {
    issues.push({ rule: 'schema', path: ['table', 'builtFrom', 'manifestVersion'], message: 'table manifest version does not match its compile source' });
  }
  if (table.builtFrom.configVersion !== brandConfig.configVersion) {
    issues.push({ rule: 'schema', path: ['table', 'builtFrom', 'configVersion'], message: 'table configuration version does not match its compile source' });
  }

  const compiledPolicy = compilePolicy({ manifest, brandConfig, copyVariants });
  const orderedStateIds = compiledPolicy.ok ? productOrderingStateIds(manifest, brandConfig, compiledPolicy.policies) : [];
  if (orderedStateIds.length > 0) {
    if (products === undefined || catalogSnapshotId === undefined) {
      issues.push({ rule: 'product-order', path: ['products'], message: 'product ordering requires frozen catalog facts and snapshot identity' });
    } else {
      if (table.builtFrom.catalogSnapshot !== catalogSnapshotId) {
        issues.push({ rule: 'product-order', path: ['table', 'builtFrom', 'catalogSnapshot'], message: 'table catalog snapshot does not match the frozen catalog source' });
      }
      validateProductOrder(table.productOrder, products, orderedStateIds, issues);
    }
  } else if (Object.keys(table.productOrder).length > 0) {
    issues.push({ rule: 'product-order', path: ['table', 'productOrder'], message: 'a manifest without product ordering must not emit product order' });
  }

  for (const [testIndex, zoneTest] of table.zoneTests.entries()) {
    for (const stateId of Object.keys(zoneTest.treatmentByState)) {
      if (!intentStateIds.has(stateId)) {
        issues.push({
          rule: 'row-against-config',
          path: ['table', 'zoneTests', testIndex, 'treatmentByState', stateId],
          message: `zone test treatment state "${stateId}" is not in brandConfig.intentStates`,
        });
      }
    }
  }

  for (const [pageTypeId, stateRows] of Object.entries(table.rows)) {
    const pageType = pageTypes.get(pageTypeId);
    if (!pageType) {
      issues.push({
        rule: 'row-against-manifest',
        path: ['table', 'rows', pageTypeId],
        message: `page type "${pageTypeId}" is not in the manifest`,
      });
      continue;
    }

    const manifestZones = new Map(pageType.zones.map((zone) => [zone.id, zone]));
    for (const [stateId, row] of Object.entries(stateRows)) {
      const rowPath = ['table', 'rows', pageTypeId, stateId] as const;
      if (!intentStateIds.has(stateId)) {
        issues.push({
          rule: 'row-against-config',
          path: [...rowPath],
          message: `row state "${stateId}" is not in brandConfig.intentStates`,
        });
      }
      // 04-contracts.md:94-95 requires an entry for every manifest zone; wide
      // pages may leave a zone out only through `order`.
      for (const manifestZone of pageType.zones) {
        if (!(manifestZone.id in row.zones)) {
          issues.push({
            rule: 'row-against-manifest',
            path: [...rowPath, 'zones', manifestZone.id],
            message: `zone "${manifestZone.id}" from page type "${pageTypeId}" has no entry in the row`,
          });
        }
      }
      for (const [zoneId, tableZone] of Object.entries(row.zones)) {
        const zonePath = [...rowPath, 'zones', zoneId];
        const manifestZone = manifestZones.get(zoneId);
        if (!manifestZone) {
          issues.push({
            rule: 'row-against-manifest',
            path: zonePath,
            message: `zone "${zoneId}" is not in page type "${pageTypeId}"`,
          });
          continue;
        }

        for (const [offeredIndex, candidateId] of tableZone.offered.entries()) {
          if (!manifestZone.candidates.includes(candidateId)) {
            issues.push({
              rule: 'row-against-manifest',
              path: [...zonePath, 'offered', offeredIndex],
              message: `candidate "${candidateId}" is not offered by manifest zone "${zoneId}"`,
            });
          }
        }

        if (tableZone.show === 'none') {
          // 04-contracts.md:94-97 permits `none` only for a none-default zone
          // with no offered candidate.
          if (manifestZone.default !== 'none' || tableZone.offered.length > 0) {
            issues.push({
              rule: 'row-against-manifest',
              path: [...zonePath, 'show'],
              message: `zone "${zoneId}" may show "none" only when its manifest default is "none" and no candidate is offered`,
            });
          }
        } else if (!manifestZone.candidates.includes(tableZone.show)) {
          issues.push({
            rule: 'row-against-manifest',
            path: [...zonePath, 'show'],
            message: `shown candidate "${tableZone.show}" is not in manifest zone "${zoneId}"`,
          });
        } else if (tableZone.show !== 'none' && tableZone.offered.length > 0 && !tableZone.offered.includes(tableZone.show)) {
          issues.push({
            rule: 'row-against-manifest',
            path: [...zonePath, 'show'],
            message: `shown candidate "${tableZone.show}" is not in the row's offered options`,
          });
        } else if (tableZone.offered.length === 0 && tableZone.show !== manifestZone.default) {
          // 04-contracts.md:94-97 requires the zone default when no candidate
          // is eligible.
          issues.push({
            rule: 'row-against-manifest',
            path: [...zonePath, 'show'],
            message: `zone "${zoneId}" must show its default when no candidate is offered`,
          });
        }

        const manifestCopySlots = new Map((manifestZone.copySlots ?? []).map((slot) => [slot.id, slot]));
        for (const [copySlotId, copyChoice] of Object.entries(tableZone.copy ?? {})) {
          const copySlotPath = [...zonePath, 'copy', copySlotId];
          const manifestCopySlot = manifestCopySlots.get(copySlotId);
          if (!manifestCopySlot) {
            issues.push({
              rule: 'row-against-manifest',
              path: copySlotPath,
              message: `copy slot "${copySlotId}" is not in manifest zone "${zoneId}"`,
            });
            continue;
          }

          if (copyChoice.offered.length > 0 && !copyChoice.offered.includes(copyChoice.show)) {
            issues.push({
              rule: 'copy',
              path: [...copySlotPath, 'show'],
              message: `shown copy variant "${copyChoice.show}" is not in the slot's offered options`,
            });
          } else if (copyChoice.offered.length === 0 && copyChoice.show !== manifestCopySlot.default) {
            // 04-contracts.md:213: when no variant is eligible, the zone renders
            // its default until the variant is re-approved.
            issues.push({
              rule: 'copy',
              path: [...copySlotPath, 'show'],
              message: `copy slot "${copySlotId}" must show its default when no variant is offered`,
            });
          }

          // 04-contracts.md:313-315: a copy slot with one offered variant is
          // pinned and says so; every other slot still carries an explanation.
          if (copyChoice.offered.length === 1 && (copyChoice.pinned !== true || !copyChoice.reason.includes('pinned'))) {
            issues.push({
              rule: 'copy',
              path: copySlotPath,
              message: `copy slot "${copySlotId}" with one offered variant must be pinned with a "pinned" reason`,
            });
          } else if (copyChoice.offered.length !== 1 && copyChoice.pinned === true) {
            issues.push({
              rule: 'copy',
              path: [...copySlotPath, 'pinned'],
              message: `copy slot "${copySlotId}" may be pinned only when one variant is offered`,
            });
          }

          const referencedVariantIds = [...new Set([...copyChoice.offered, copyChoice.show])];
          for (const variantId of referencedVariantIds) {
            const offeredIndex = copyChoice.offered.indexOf(variantId);
            const referencePath = variantId === copyChoice.show
              ? [...copySlotPath, 'show']
              : [...copySlotPath, 'offered', offeredIndex];
            // QUESTION: 04 does not state whether copy variant IDs are unique in
            // this array. Validate every matching record rather than pick one.
            const matchingVariants = copyVariants
              .map((variant, index) => ({ variant, index }))
              .filter(({ variant }) => variant.id === variantId);
            if (matchingVariants.length === 0) {
              issues.push({
                rule: 'copy',
                path: referencePath,
                message: `copy variant "${variantId}" is absent from copyVariants`,
              });
              continue;
            }

            for (const { variant, index } of matchingVariants) {
              if (variant.status !== 'approved' || variant.approval === null) {
                issues.push({
                  rule: 'copy',
                  path: ['copyVariants', index, 'status'],
                  message: `copy variant "${variant.id}" is not approved`,
                });
              }

              if (variant.approval !== null) {
                const reviewBy = variant.approval.reviewBy;
                if (!z.iso.date().safeParse(reviewBy).success || reviewBy < asOf) {
                  issues.push({
                    rule: 'copy',
                    path: ['copyVariants', index, 'approval', 'reviewBy'],
                    message: `copy variant "${variant.id}" needs a valid review-by date on or after ${asOf}`,
                  });
                }
              }

              for (const [dependencyIndex, dependency] of variant.dependsOn.entries()) {
                const policy = policies.get(dependency.policy);
                if (!policy) {
                  // 04-contracts.md:94-98 fails copy whose dependency is not in
                  // the brand configuration, whether removed or never listed.
                  issues.push({
                    rule: 'copy',
                    path: ['copyVariants', index, 'dependsOn', dependencyIndex],
                    message: `copy variant "${variant.id}" depends on missing policy "${dependency.policy}"`,
                  });
                } else if (policy.revision !== dependency.revision) {
                  issues.push({
                    rule: 'copy',
                    path: ['copyVariants', index, 'dependsOn', dependencyIndex, 'revision'],
                    message: `copy variant "${variant.id}" depends on policy "${dependency.policy}" revision "${dependency.revision}", not current revision "${policy.revision}"`,
                  });
                }
              }

              if (variant.slot.pageType !== pageTypeId || variant.slot.zoneId !== zoneId || variant.slot.slotId !== copySlotId) {
                issues.push({
                  rule: 'copy',
                  path: ['copyVariants', index, 'slot'],
                  message: `copy variant "${variant.id}" does not belong to ${pageTypeId}.${zoneId}.${copySlotId}`,
                });
              }
            }
          }
        }
      }

      if (row.order && pageType.freedom !== 'wide') {
        issues.push({
          rule: 'row-against-manifest',
          path: [...rowPath, 'order'],
          message: `order is allowed only on wide pages, not "${pageType.freedom}" pages`,
        });
      }
      const orderedZones = new Set<string>();
      for (const [orderIndex, zoneId] of (row.order ?? []).entries()) {
        if (!manifestZones.has(zoneId)) {
          issues.push({
            rule: 'row-against-manifest',
            path: [...rowPath, 'order', orderIndex],
            message: `ordered zone "${zoneId}" is not in page type "${pageTypeId}"`,
          });
        }
        if (!(zoneId in row.zones)) {
          issues.push({
            rule: 'row-against-manifest',
            path: [...rowPath, 'order', orderIndex],
            message: `ordered zone "${zoneId}" has no entry in the row`,
          });
        }
        if (orderedZones.has(zoneId)) {
          issues.push({
            rule: 'row-against-manifest',
            path: [...rowPath, 'order', orderIndex],
            message: `ordered zone "${zoneId}" is repeated`,
          });
        }
        orderedZones.add(zoneId);
      }

      const shownZones = shownZoneIds(pageType, row);
      const barredTags = new Set(brandConfig.barredTags[stateId] ?? []);
      validateCandidateBars(pageType, row, manifest.candidates, barredTags, [...rowPath], issues);
      for (const zoneId of shownZones) {
        const tableZone = row.zones[zoneId];
        if (!tableZone) {
          continue;
        }
        for (const [copySlotId, copyChoice] of Object.entries(tableZone.copy ?? {})) {
          const matchingVariants = copyVariants
            .map((variant, index) => ({ variant, index }))
            .filter(({ variant }) => variant.id === copyChoice.show);
          for (const { variant, index } of matchingVariants) {
            const barredCopyTags = variant.tags.filter((tag) => barredTags.has(tag));
            if (barredCopyTags.length > 0) {
              issues.push({
                rule: 'bars',
                path: ['copyVariants', index, 'tags'],
                message: `shown copy variant "${variant.id}" carries barred tag(s): ${barredCopyTags.join(', ')}`,
              });
            }
          }
        }
      }
      validateWholePage(pageType, row, [...rowPath], issues);
    }
  }

  for (const [testIndex, zoneTest] of table.zoneTests.entries()) {
    const testPath = ['table', 'zoneTests', testIndex] as const;
    const pageType = pageTypes.get(zoneTest.pageType);
    if (!pageType) {
      issues.push({
        rule: 'row-against-manifest',
        path: [...testPath, 'pageType'],
        message: `zone test page type "${zoneTest.pageType}" is not in the manifest`,
      });
      continue;
    }

    const manifestZone = pageType.zones.find((zone) => zone.id === zoneTest.zoneId);
    if (!manifestZone) {
      issues.push({
        rule: 'row-against-manifest',
        path: [...testPath, 'zoneId'],
        message: `zone test zone "${zoneTest.zoneId}" is not in page type "${zoneTest.pageType}"`,
      });
      continue;
    }

    for (const [stateId, row] of Object.entries(table.rows[zoneTest.pageType] ?? {})) {
      const rowZone = row.zones[zoneTest.zoneId];
      if (!rowZone) {
        continue;
      }
      const barredTags = new Set(brandConfig.barredTags[stateId] ?? []);
      const defaultRow: TableRow = {
        ...row,
        zones: { ...row.zones, [zoneTest.zoneId]: { ...rowZone, show: manifestZone.default } },
      };
      const defaultArmName = `zone test "${zoneTest.testId}" default arm`;
      validateCandidateBars(pageType, defaultRow, manifest.candidates, barredTags, [...testPath, 'defaultArm'], issues, defaultArmName);
      validateWholePage(pageType, defaultRow, [...testPath, 'defaultArm'], issues, defaultArmName);

      const treatment = zoneTest.treatmentByState[stateId];
      if (treatment === undefined) {
        continue;
      }
      const treatmentRow: TableRow = {
        ...row,
        zones: { ...row.zones, [zoneTest.zoneId]: { ...rowZone, show: treatment } },
      };
      const treatmentArmName = `zone test "${zoneTest.testId}" treatment arm`;
      validateCandidateBars(pageType, treatmentRow, manifest.candidates, barredTags, [...testPath, 'treatmentArm'], issues, treatmentArmName);
      validateWholePage(pageType, treatmentRow, [...testPath, 'treatmentArm'], issues, treatmentArmName);
    }
  }

  const uniqueIssues = deduplicateIssues(issues);
  return { ok: uniqueIssues.length === 0, issues: uniqueIssues };
}
