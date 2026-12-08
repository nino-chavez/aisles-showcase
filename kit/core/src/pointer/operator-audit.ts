import type { PointerOperationResult } from './operation-result.js';

export const OPERATOR_ACTIONS = ['publish', 'rollback', 'setProgram', 'setZone', 'startZoneTest', 'stopZoneTest', 'launch', 'stop', 'markRead',
  'programOff', 'programOn', 'zoneOff', 'zoneCurrent', 'approveProgram', 'approveZone', 'endRun', 'finalClose'] as const;
export type OperatorAction = typeof OPERATOR_ACTIONS[number];
export type OperatorRefusal = Exclude<PointerOperationResult, { ok: true }>['reason']
  | 'draft_not_found'
  | 'table_identity_mismatch'
  | 'conflict'
  | import('../contracts/operator-control.js').ControlRefusal;

export interface OperatorAuditRow {
  seq: number;
  clientId: string;
  at: string;
  actor: string;
  action: OperatorAction;
  args: Record<string, string>;
  fromSnapshotId: string | null;
  toSnapshotId: string | null;
  outcome: 'applied' | OperatorRefusal;
}
