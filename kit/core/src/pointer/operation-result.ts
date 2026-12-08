// The outcome of one pointer operation, in a module with no runtime import: the operator audit types reach it from
// the analysis entry, which the console type-checks without Node's types, so nothing here may import node:crypto.
import type { Pointer, ZoneTestRun } from '../contracts/layout-table-and-pointer.js';

export type PointerOperationResult =
  | { ok: true; pointer: Pointer; zoneTestUpdates: ZoneTestRun[] }
  | {
    ok: false;
    reason:
      | 'unknown_table'
      | 'table_not_publishable'
      | 'not_previously_published'
      | 'running_test_changed'
      | 'unknown_test'
      | 'run_id_in_use'
      | 'page_type_test_running'
      | 'unknown_run'
      | 'invalid_run_time'
      | 'program_run_not_running'
      | 'program_run_already_running'
      | 'end_run_coordination_unavailable'
      | 'snapshot_not_new'
      | 'verified_control_required';
  };
