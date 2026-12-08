import type { BrandConfig } from '../contracts/brand-config.js';
import type { ApprovedCopySet } from '../contracts/copy-variant-and-approved-asset.js';
import type { LayoutTable, TableZone } from '../contracts/layout-table-and-pointer.js';
import type { PageManifest, Zone } from '../contracts/page-manifest.js';
import type { PreviewIndex } from '../contracts/preview.js';

type PreviewPage = PreviewIndex['pages'][number];

export type ExplanationStatus = 'chosen' | 'copy-chosen' | 'one-option' | 'hidden' | 'same-for-every-shopper';

export type ExplainedOption = {
  name: string;
  description: string;
};

export type ExplainedCopySlot = {
  name: string;
  shownText: string;
  approvedVersions: number;
};

export type ExplainedZone = {
  name: string;
  status: ExplanationStatus;
  statusText: string;
  shown: ExplainedOption | null;
  otherApprovedOptions: ExplainedOption[];
  copy: ExplainedCopySlot[];
  why: string;
  secondaryReason?: string;
  /** Where the zone begins in the stored page, for a #fragment; not display text. */
  anchor?: string;
};

export type ExplanationArm =
  | { kind: 'table'; text: 'Table choice' }
  | { kind: 'zone-test-treatment'; text: 'Treatment'; testName: string }
  | { kind: 'zone-test-default'; text: "Today's section"; testName: string }
  | { kind: 'host-branch'; text: string; name: string };

export type PageExplanation = {
  pageName: string;
  shopperName: string;
  meaning?: string;
  isToday: boolean;
  arm: ExplanationArm;
  sameForEveryShopper: boolean;
  zones: ExplainedZone[];
};

export type ExplainPageInput = {
  table: LayoutTable;
  manifest: PageManifest;
  config: BrandConfig;
  copySet: ApprovedCopySet;
  page: PreviewPage;
};

function titleCase(id: string): string {
  return id.split('-').filter(Boolean).map((part) => part[0]!.toUpperCase() + part.slice(1)).join(' ');
}

function displayName(value: { id: string; label?: string }): string {
  return value.label ?? titleCase(value.id);
}

function descriptionWithoutSource(description: string): string {
  return description.replace(/\s*Source:\s.*$/s, '').trim();
}

function optionFor(manifest: PageManifest, candidateId: string): ExplainedOption {
  const candidate = manifest.candidates[candidateId];
  if (!candidate) throw new Error(`Preview names an unknown approved option: ${candidateId}`);
  return {
    name: displayName(candidate),
    description: descriptionWithoutSource(candidate.description),
  };
}

function shopperName(label: string): string {
  return `${label} shoppers`;
}

function tableArm(page: PreviewPage, table: LayoutTable): ExplanationArm {
  if (page.arm === 'table') return { kind: 'table', text: 'Table choice' };

  const [testId, selected] = page.arm.split(':', 2);
  const zoneTest = table.zoneTests.find((test) => test.testId === testId);
  if (zoneTest && selected === 'candidate') {
    return { kind: 'zone-test-treatment', text: 'Treatment', testName: titleCase(zoneTest.testId) };
  }
  if (zoneTest && selected === 'default') {
    return { kind: 'zone-test-default', text: "Today's section", testName: titleCase(zoneTest.testId) };
  }
  return { kind: 'host-branch', text: titleCase(page.arm), name: titleCase(page.arm) };
}

function isSameForEveryShopper(table: LayoutTable, pageType: string): boolean {
  const rows = Object.values(table.rows[pageType] ?? {});
  if (rows.length === 0) return true;
  return rows.every((row) => JSON.stringify(row.zones) === JSON.stringify(rows[0]!.zones));
}

function hasSameChoiceForEveryShopper(table: LayoutTable, pageType: string, zoneId: string, zone: TableZone): boolean {
  return Object.values(table.rows[pageType] ?? {}).every((row) => {
    const other = row.zones[zoneId];
    return other !== undefined
      && other.show === zone.show
      && JSON.stringify(other.copy ?? {}) === JSON.stringify(zone.copy ?? {});
  });
}

function copySlots(
  page: PreviewPage,
  tableZone: TableZone,
  zone: Zone,
  copyById: Map<string, string>,
): ExplainedCopySlot[] {
  const pageZone = page.zones[zone.id];
  if (!pageZone) throw new Error(`Preview is missing zone ${zone.id}`);

  return (zone.copySlots ?? []).map((slot) => {
    const shownId = pageZone.copy[slot.id];
    if (!shownId) throw new Error(`Preview is missing copy for ${zone.id}.${slot.id}`);
    const text = copyById.get(shownId);
    if (text === undefined) throw new Error(`Preview names copy outside the approved set: ${shownId}`);
    return {
      name: titleCase(slot.id),
      shownText: text,
      approvedVersions: tableZone.copy?.[slot.id]?.offered.length ?? 1,
    };
  });
}

function listNames(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** "heading is chosen from 3 approved versions", or "eyebrow, headline and body are chosen from 3 approved versions each". */
function copyChoiceClause(slots: ExplainedCopySlot[]): string {
  const names = listNames(slots.map((slot) => slot.name.toLowerCase()));
  const counts = slots.map((slot) => slot.approvedVersions);
  const min = Math.min(...counts);
  const max = Math.max(...counts);
  const versions = min === max
    ? `${min} approved versions${slots.length > 1 ? ' each' : ''}`
    : `${min} to ${max} approved versions`;
  return `${names} ${slots.length > 1 ? 'are' : 'is'} chosen from ${versions}`;
}

function isTodayRow(page: PreviewPage, stateIsDefault: boolean): boolean {
  return stateIsDefault || Object.values(page.zones).every((zone) => zone.isDefault);
}

/**
 * Builds the console's shared explanation for one stored preview page. It does
 * not render or infer a page: the preview entry is the record of what rendered.
 */
export function explainPage({ table, manifest, config, copySet, page }: ExplainPageInput): PageExplanation {
  const pageType = manifest.pageTypes.find((entry) => entry.id === page.pageType);
  if (!pageType) throw new Error(`Preview names an unknown page type: ${page.pageType}`);
  const state = config.intentStates.find((entry) => entry.id === page.state);
  if (!state) throw new Error(`Preview names a state outside the configuration: ${page.state}`);
  const row = table.rows[page.pageType]?.[page.state];
  if (!row) throw new Error(`Table has no row for ${page.pageType}/${page.state}`);

  const copyById = new Map(copySet.variants.map((variant) => [variant.id, variant.text]));
  const arm = tableArm(page, table);
  const sameForEveryShopper = isSameForEveryShopper(table, page.pageType);

  const zones = pageType.zones.map((zone) => {
    const tableZone = row.zones[zone.id];
    const pageZone = page.zones[zone.id];
    if (!tableZone) throw new Error(`Table row is missing zone ${zone.id}`);
    if (!pageZone) throw new Error(`Preview is missing zone ${zone.id}`);
    if (page.arm === 'table' && pageZone.shown !== tableZone.show) {
      throw new Error(`Preview does not belong to the table for zone ${zone.id}`);
    }

    const copy = copySlots(page, tableZone, zone, copyById);
    const chosenCopy = copy.filter((slot) => slot.approvedVersions > 1);
    const sameChoice = hasSameChoiceForEveryShopper(table, page.pageType, zone.id, tableZone);
    const hidden = pageZone.shown === 'none';
    const shoppers = shopperName(state.label).toLowerCase();

    // A fixed candidate can arrive as the row default with an empty offered
    // list: the table had no eligible choice to make. Its manifest still has
    // the one approved option the shopper saw.
    const approvedOptionCount = tableZone.offered.length || (zone.candidates.includes(tableZone.show) ? 1 : 0);
    const status: ExplanationStatus = hidden
      ? 'hidden'
      : approvedOptionCount <= 1 && chosenCopy.length === 0
        ? 'one-option'
        : sameChoice
          ? 'same-for-every-shopper'
          : approvedOptionCount > 1
            ? 'chosen'
            : 'copy-chosen';
    const statusText = status === 'hidden'
      ? 'Hidden for this shopper'
      : status === 'one-option'
        ? 'Fixed: one approved option'
        : status === 'same-for-every-shopper'
          ? 'Same for every shopper'
          : status === 'copy-chosen'
            ? `Copy chosen for ${shoppers}`
            : `Chosen for ${shoppers}`;
    // Every slot chosen per shopper is named, and a section with several approved options says so, so the
    // sentence never claims one option where the table offered more.
    const copyClause = chosenCopy.length === 0 ? '' : copyChoiceClause(chosenCopy);
    const why = status === 'hidden' || status === 'one-option' || status === 'same-for-every-shopper'
      ? statusText
      : status === 'chosen'
        ? `Chosen for ${shoppers} from ${approvedOptionCount} approved options${copyClause ? `; its ${copyClause}` : ''}`
        : `Its ${copyClause.replace(' are chosen', ` are chosen for ${shoppers}`).replace(' is chosen', ` is chosen for ${shoppers}`)}; the section itself has one approved option`;
    const secondaryReason = !['provider choice', 'pinned'].includes(tableZone.reason.trim().toLowerCase())
      ? tableZone.reason
      : undefined;

    return {
      name: displayName(zone),
      status,
      statusText,
      shown: hidden ? null : optionFor(manifest, pageZone.shown),
      otherApprovedOptions: tableZone.offered
        .filter((candidateId) => candidateId !== pageZone.shown)
        .map((candidateId) => optionFor(manifest, candidateId)),
      copy,
      why,
      ...(secondaryReason ? { secondaryReason } : {}),
      ...(pageZone.anchor ? { anchor: pageZone.anchor } : {}),
    };
  });

  return {
    pageName: displayName(pageType),
    shopperName: shopperName(state.label),
    ...(state.meaning ? { meaning: state.meaning } : {}),
    // 04 §2: for 'unclear', unclearRowIsDefault is true unless the configuration says otherwise.
    isToday: isTodayRow(page, state.id === 'unclear' ? state.unclearRowIsDefault !== false : state.unclearRowIsDefault === true),
    arm,
    sameForEveryShopper,
    zones,
  };
}
