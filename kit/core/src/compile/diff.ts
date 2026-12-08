import type { LayoutTable, TableRow, TableZone } from '../contracts/layout-table-and-pointer.js';

export interface DraftVersionChange {
  previous: string;
  next: string;
  changed: boolean;
}

export interface DraftContentHashChange {
  previous: string;
  next: string;
  changed: boolean;
}

export interface DraftZoneChange {
  pageTypeId: string;
  stateId: string;
  zoneId: string;
  change: 'added' | 'removed' | 'changed';
  previous?: TableZone['show'];
  next?: TableZone['show'];
}

export interface DraftOrderChange {
  pageTypeId: string;
  stateId: string;
  previous: string[];
  next: string[];
}

export interface DraftCopyChange {
  pageTypeId: string;
  stateId: string;
  zoneId: string;
  slotId: string;
  previous?: string;
  next?: string;
}

export interface DraftDifference {
  version: DraftVersionChange;
  contentHash: DraftContentHashChange;
  zones: DraftZoneChange[];
  order: DraftOrderChange[];
  copy: DraftCopyChange[];
}

function sortedUnion(...groups: readonly (readonly string[])[]): string[] {
  return [...new Set(groups.flat())].sort((left, right) => left.localeCompare(right));
}

function sameValues(left: readonly string[] | undefined, right: readonly string[] | undefined): boolean {
  const normalizedLeft = left ?? [];
  const normalizedRight = right ?? [];
  return normalizedLeft.length === normalizedRight.length
    && normalizedLeft.every((value, index) => value === normalizedRight[index]);
}

function copyChoice(zone: TableZone | undefined, slotId: string): string | undefined {
  return zone?.copy?.[slotId]?.show;
}

function tableRow(table: LayoutTable, pageTypeId: string, stateId: string): TableRow | undefined {
  return table.rows[pageTypeId]?.[stateId];
}

export function diffDrafts(previous: LayoutTable, next: LayoutTable): DraftDifference {
  const zones: DraftZoneChange[] = [];
  const order: DraftOrderChange[] = [];
  const copy: DraftCopyChange[] = [];

  for (const pageTypeId of sortedUnion(Object.keys(previous.rows), Object.keys(next.rows))) {
    const previousStates = previous.rows[pageTypeId];
    const nextStates = next.rows[pageTypeId];
    for (const stateId of sortedUnion(Object.keys(previousStates ?? {}), Object.keys(nextStates ?? {}))) {
      const previousRow = tableRow(previous, pageTypeId, stateId);
      const nextRow = tableRow(next, pageTypeId, stateId);

      if (!sameValues(previousRow?.order, nextRow?.order)) {
        order.push({
          pageTypeId,
          stateId,
          previous: [...(previousRow?.order ?? [])],
          next: [...(nextRow?.order ?? [])],
        });
      }

      for (const zoneId of sortedUnion(Object.keys(previousRow?.zones ?? {}), Object.keys(nextRow?.zones ?? {}))) {
        const previousZone = previousRow?.zones[zoneId];
        const nextZone = nextRow?.zones[zoneId];
        if (previousZone === undefined || nextZone === undefined) {
          zones.push({
            pageTypeId,
            stateId,
            zoneId,
            change: previousZone === undefined ? 'added' : 'removed',
            ...(previousZone === undefined ? {} : { previous: previousZone.show }),
            ...(nextZone === undefined ? {} : { next: nextZone.show }),
          });
        } else if (previousZone.show !== nextZone.show) {
          zones.push({
            pageTypeId,
            stateId,
            zoneId,
            change: 'changed',
            previous: previousZone.show,
            next: nextZone.show,
          });
        }

        for (const slotId of sortedUnion(
          Object.keys(previousZone?.copy ?? {}),
          Object.keys(nextZone?.copy ?? {}),
        )) {
          const previousChoice = copyChoice(previousZone, slotId);
          const nextChoice = copyChoice(nextZone, slotId);
          if (previousChoice !== nextChoice) {
            copy.push({ pageTypeId, stateId, zoneId, slotId, ...(previousChoice === undefined ? {} : { previous: previousChoice }), ...(nextChoice === undefined ? {} : { next: nextChoice }) });
          }
        }
      }
    }
  }

  return {
    version: {
      previous: previous.tableVersion,
      next: next.tableVersion,
      changed: previous.tableVersion !== next.tableVersion,
    },
    contentHash: {
      previous: previous.contentHash,
      next: next.contentHash,
      changed: previous.contentHash !== next.contentHash,
    },
    zones,
    order,
    copy,
  };
}
