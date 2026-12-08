import { DurableObject } from 'cloudflare:workers';
import postgres from 'postgres';

import { LayoutTableSchema, PointerSchema, ZoneTestRunSchema, type Pointer, type ZoneTestRun } from '../../contracts/layout-table-and-pointer.js';
import { readProgramRun, readRunningProgramRun, reconcileRunTerminal } from '../operator.js';
import { assessFinalCloseEvidence } from '../../analysis/final-close-evidence.js';
import { reloadFinalCloseEvidence } from '../../analysis/final-close-store.js';
import type { FinalCloseEvidence } from '../../contracts/final-report-review.js';
import type { ProgramRun } from '../../contracts/program-run.js';
import { programRunFromCheck } from '../../analysis/sample-size.js';
import {
  ProgramLaunchEvidenceRequestSchema,
  type ProgramLaunchActionResult,
  type ProgramLaunchEvidenceRequest,
  type ProgramLaunchEvidenceResult,
} from '../../contracts/program-launch.js';
import {
  ProgramReportCompletionSchema,
  PROGRAM_REPORT_JOURNAL_LIMITS,
  ProgramReportRequestSchema,
  programReportIds,
  programReportSlotId,
  parseProgramReportEnvelope,
  parseProgramReportMaterial,
  type FrozenProgramReportMaterial,
  type ProgramReportCompletion,
  type ProgramReportRefusal,
  type ProgramReportReservation,
  type ProgramReportWork,
} from '../../contracts/program-report.js';
import {
  CoreControlCommandSchema,
  ControlHoldSchema,
  OperatorControlContextSchema,
  PublicationControlCommandSchema,
  type ControlHold,
  type ControlResult,
  type ControlState,
  type CoreControlCommand,
  type OperatorControlContext,
  type PublicationControlCommand,
  type PublicationRecoveryResult,
} from '../../contracts/operator-control.js';
import { PublicationReceiptSchema, reviewQualifiesRender, samePublicationSource, type PublicationReceipt } from '../../contracts/publication.js';
import { PublicationAdmissionSchema, type PublicationAdmission, type PublicationReservation } from '../../publication/operation.js';
import { readExactPublishedTable } from '../../publication/published-table.js';
import {
  publish,
  launchProgram,
  endProgram,
  rollback,
  setProgram,
  setZone,
  startZoneTest,
  stopZoneTest,
  type PointerOperationDependencies,
  type PointerOperationResult,
  type StoredPointerTable,
} from '../../pointer/operations.js';
import { hashZoneTestDefinition } from '../../pointer/operations.js';
import type { OperatorAction, OperatorAuditRow, OperatorRefusal } from '../../pointer/operator-audit.js';
import {
  ZONE_TEST_RUN_READ_MAX_BYTES,
  ZoneTestReadClientIdSchema,
  ZoneTestRunReadRequestSchema,
  ZoneTestRunReadResultSchema,
  type ZoneTestRunReadRequest,
  type ZoneTestRunReadResult,
} from '../../contracts/zone-test-read.js';
import { ZoneTestSampleCheckSchema, ZoneTestStartRequestSchema, zoneTestSampleKey, type ZoneTestStartRequest } from '../../contracts/zone-test-lifecycle.js';
import { PROTECTED_READER_LIMIT, PublicationHistoryEntrySchema, type PublicationHistoryEntry } from '../../contracts/protected-readers.js';
import { readBoundedZoneTestObject, zoneTestDeadline } from '../zone-test-io.js';

type PointerRow = Record<string, string | null> & { pointer: string | null };

export type PointerCompareAndSetResult =
  | { ok: true; pointer: Pointer }
  | { ok: false; reason: 'conflict' };

export type { OperatorAction, OperatorAuditRow } from '../../pointer/operator-audit.js';

type JsonRow = Record<string, string | number | null>;
type HoldRow = { scope_key: string; hold: string };
type RequestRow = { binding: string; payload: string; result: string };
type PublicationOperationRow = { user_id: string; request_id: string; payload: string; intent: string; publication_id: string; result: string | null };
type PublicationSavedRow = { request_id: string; saved: string };
type PublicationStorageAttemptRow = { request_id: string; attempted: string };
type PublicationPreflightRefusalRow = { user_id: string; request_id: string; payload: string; result: string };
type PublicationPriorLive = { tableVersion: string | null; publicationId: string | null };
type PublicationIntent = { admission: PublicationAdmission; publicationId: string; admittedAt: string; priorLive: PublicationPriorLive };
type EndRunRow = { request_id: string; binding: string; payload: string; intent: string; result: string | null };
type TerminalCommand = Extract<CoreControlCommand, { action: 'endRun' | 'finalClose' }>;
type EndRunIntent = {
  clientId: string;
  runId: string;
  requestId: string;
  expectedSnapshotId: string | null;
  actor: string;
  sessionId: string;
  endedAt: string;
  terminalStatus: 'read' | 'aborted';
  reviewId?: string;
  reportId?: string;
  reportDigest?: string;
  evidenceVerified?: boolean;
};
type LaunchOperationRow = { request_id: string; binding: string; payload: string; intent: string | null; result: string | null };
type LaunchIntent = {
  clientId: string;
  requestId: string;
  request: ProgramLaunchEvidenceRequest;
  actor: string;
  sessionId: string;
  savedAt: string;
  snapshotId: string;
  tableVersion: string;
  hold: ControlHold;
  run?: ProgramRun;
  receipt?: string;
};
type LaunchReservation = ProgramLaunchActionResult | { ok: true; state: 'reserved' } | { ok: true; state: 'frozen'; run: ProgramRun; receipt: string };
type LaunchFrozen = ProgramLaunchActionResult | { ok: true; state: 'frozen'; run: ProgramRun; receipt: string };
type ProgramReportOperationRow = { request_id: string; saved_cutoff: string | null; binding: string; payload: string; intent: string; state: string; envelope: string | null; envelope_digest: string | null; completion: string | null; outcome: string | null };
type ProgramReportIntent = {
  schemaVersion: 1;
  clientId: string;
  runId: string;
  requestId: string;
  target: 'final' | 'monthly';
  savedCutoff: string | null;
  slotId: string;
  requester: { userId: string; sessionId: string; role: 'operator' | 'principal' };
  admittedAt: string;
  jobId: string;
  reportId: string;
  frozen?: FrozenProgramReportMaterial;
};
type ZoneStartRow = { request_id: string; binding: string; payload: string; result: string | null };
type PublishedZoneEvidenceRow = { publication_id: string; rendered: string };

function initialPointer(clientId: string, actor: string, at: string): Pointer {
  return {
    clientId,
    tableVersion: null,
    generation: 0,
    program: 'off',
    programRun: null,
    zones: {},
    zoneTests: [],
    updatedAt: at,
    updatedBy: actor,
    snapshotId: crypto.randomUUID(),
  };
}

export class PointerObject extends DurableObject {
  private readonly bindings: Cloudflare.Env;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.bindings = env;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS pointer (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        pointer TEXT NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS published_versions (
        table_version TEXT PRIMARY KEY
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS zone_test_runs (
        run_id TEXT PRIMARY KEY,
        run TEXT NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS zone_test_start_operations (
      request_id TEXT PRIMARY KEY, binding TEXT NOT NULL, payload TEXT NOT NULL, result TEXT
    )`);
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS zone_test_results (
      run_id TEXT PRIMARY KEY, result TEXT NOT NULL
    )`);
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS published_zone_test_evidence (
      publication_id TEXT PRIMARY KEY, rendered TEXT NOT NULL
    )`);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS operator_audit (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        row TEXT NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS control_holds (
        scope_key TEXT PRIMARY KEY,
        hold TEXT NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS control_requests (
        request_id TEXT PRIMARY KEY,
        binding TEXT NOT NULL,
        payload TEXT NOT NULL,
        result TEXT NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS publication_operations (
        user_id TEXT NOT NULL,
        request_id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        intent TEXT NOT NULL,
        publication_id TEXT NOT NULL UNIQUE,
        result TEXT
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS publication_saved_operations (
        request_id TEXT PRIMARY KEY,
        saved TEXT NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS publication_storage_attempts (
        request_id TEXT PRIMARY KEY,
        attempted TEXT NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS publication_preflight_refusals (
        user_id TEXT NOT NULL,
        request_id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        result TEXT NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS publication_receipts (
        publication_id TEXT PRIMARY KEY,
        receipt TEXT NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS end_run_operations (
        request_id TEXT PRIMARY KEY,
        binding TEXT NOT NULL,
        payload TEXT NOT NULL,
        intent TEXT NOT NULL,
        result TEXT
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS launch_operations (
        request_id TEXT PRIMARY KEY,
        binding TEXT NOT NULL,
        payload TEXT NOT NULL,
        intent TEXT,
        result TEXT
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS program_report_operations (
        request_id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        target TEXT NOT NULL CHECK (target IN ('final', 'monthly')),
        saved_cutoff TEXT,
        binding TEXT NOT NULL,
        payload TEXT NOT NULL,
        intent TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('reserved', 'frozen', 'computed', 'reconciling', 'stored', 'refused')),
        envelope TEXT,
        envelope_digest TEXT,
        completion TEXT,
        outcome TEXT
      )
    `);
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS program_report_refusals (
      request_id TEXT PRIMARY KEY, binding TEXT NOT NULL, payload TEXT NOT NULL, outcome TEXT NOT NULL
    )`);
    const reportTable = this.ctx.storage.sql.exec<{ sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'program_report_operations'",
    ).toArray()[0];
    if (reportTable !== undefined && (!reportTable.sql.includes('envelope') || !reportTable.sql.includes('saved_cutoff') || !reportTable.sql.includes("'monthly'") || reportTable.sql.includes('UNIQUE (client_id, run_id, target)'))) {
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.sql.exec(`
          CREATE TABLE program_report_operations_next (
            request_id TEXT PRIMARY KEY,
            client_id TEXT NOT NULL,
            run_id TEXT NOT NULL,
            target TEXT NOT NULL CHECK (target IN ('final', 'monthly')),
            saved_cutoff TEXT,
            binding TEXT NOT NULL,
            payload TEXT NOT NULL,
            intent TEXT NOT NULL,
            state TEXT NOT NULL CHECK (state IN ('reserved', 'frozen', 'computed', 'reconciling', 'stored', 'refused')),
            envelope TEXT,
            envelope_digest TEXT,
            completion TEXT,
            outcome TEXT
          )
        `);
        const preservesJournal = reportTable.sql.includes('envelope');
        this.ctx.storage.sql.exec(preservesJournal ? `
          INSERT INTO program_report_operations_next (request_id, client_id, run_id, target, saved_cutoff, binding, payload, intent, state, envelope, envelope_digest, completion, outcome)
          SELECT request_id, client_id, run_id, target, NULL, binding, payload, intent, state, envelope, envelope_digest, completion, outcome
          FROM program_report_operations
        ` : `
          INSERT INTO program_report_operations_next (request_id, client_id, run_id, target, saved_cutoff, binding, payload, intent, state, envelope, envelope_digest, completion, outcome)
          SELECT request_id, client_id, run_id, target, NULL, binding, payload, intent, state, NULL, NULL, completion, NULL
          FROM program_report_operations
        `);
        this.ctx.storage.sql.exec('DROP TABLE program_report_operations');
        this.ctx.storage.sql.exec('ALTER TABLE program_report_operations_next RENAME TO program_report_operations');
        this.ctx.storage.sql.exec(`CREATE UNIQUE INDEX program_report_active_slot
          ON program_report_operations (client_id, run_id, target, COALESCE(saved_cutoff, '')) WHERE state != 'refused'`);
      });
    }
    this.ctx.storage.sql.exec(`CREATE UNIQUE INDEX IF NOT EXISTS program_report_active_slot
      ON program_report_operations (client_id, run_id, target, COALESCE(saved_cutoff, '')) WHERE state != 'refused'`);
    // An admitted terminal intent survives the user's login and this object.
    this.ctx.blockConcurrencyWhile(async () => {
      if (this.hasPendingTermination() && await this.ctx.storage.getAlarm() === null) {
        await this.ctx.storage.setAlarm(Date.now() + 30_000);
      }
    });
  }

  /** Finish only already-admitted work. No caller can introduce an intent here. */
  override async alarm(): Promise<void> {
    const row = this.ctx.storage.sql.exec<EndRunRow>(
      'SELECT request_id, binding, payload, intent, result FROM end_run_operations WHERE result IS NULL LIMIT 1',
    ).toArray()[0];
    if (!row) return;
    const context = OperatorControlContextSchema.parse(JSON.parse(row.binding));
    const command = CoreControlCommandSchema.parse(JSON.parse(row.payload));
    if (command.action !== 'endRun' && command.action !== 'finalClose') throw new Error('invalid_terminal_intent');
    const result = await this.endRun(context, command as TerminalCommand, true);
    // Cloudflare retries a failed alarm at most six times. Further service
    // recovery can also be triggered when the object next wakes with a journal.
    if (!result.ok) throw new Error('terminal_reconciliation_pending');
  }

  readControlState(): ControlState {
    const pointer = this.read();
    const rows = this.ctx.storage.sql.exec<HoldRow>('SELECT scope_key, hold FROM control_holds').toArray();
    const holds = new Map(rows.map((row) => [row.scope_key, this.parseHold(row.hold)]));
    const legacyDefault: ControlHold = pointer === null ? { state: 'clear' } : { state: 'unknown' };
    // Zone IDs are contract-checked against prototype keys before they can be
    // written; a plain object also remains serializable across an RPC boundary.
    const zones: Record<string, ControlHold> = {};
    for (const zoneId of new Set([
      ...Object.keys(pointer?.zones ?? {}),
      ...rows.filter(({ scope_key }) => scope_key.startsWith('zone:')).map(({ scope_key }) => scope_key.slice(5)),
    ])) zones[zoneId] = holds.get(`zone:${zoneId}`) ?? legacyDefault;
    const receipt = pointer?.publication ? this.readPublicationReceipt(pointer.publication.publicationId) : null;
    return { pointer, program: holds.get('program') ?? legacyDefault, zones,
      publication: receipt ? { publicationId: receipt.publicationId,
        previousPublicationId: receipt.fromPointer?.publication?.publicationId ?? null,
        reviewId: receipt.review.reviewId, renderRequestId: receipt.review.render.renderRequestId,
        action: receipt.action } : null };

  }

  async control(context: OperatorControlContext, rawCommand: CoreControlCommand): Promise<ControlResult> {
    context = OperatorControlContextSchema.parse(context);
    const command = CoreControlCommandSchema.parse(rawCommand);
    if (command.action === 'publish' || command.action === 'rollback') {
      return this.controlRefusal(context, command, 'verified_control_required');
    }
    if (command.action === 'endRun' || command.action === 'finalClose') return this.endRun(context, command as TerminalCommand);
    const tableRead = command.action === 'zoneOff' || command.action === 'zoneCurrent' || command.action === 'approveZone'
      ? await this.publishedTable(context.clientId, false)
      : null;
    // A temporary authoritative R2 failure says nothing about the table or a
    // merchant's off command. Do not journal it as an unknown-table refusal:
    // the same exact request must be able to retry after the read recovers.
    if (command.action === 'zoneOff' && tableRead?.reason === 'unavailable') return this.controlRefusal(context, command, 'publication_unavailable');
    const runId = this.read()?.programRun?.runId;
    const runningRun = command.action === 'programOn' && runId !== undefined
      ? await readRunningProgramRun(this.bindings, context.clientId, runId) : null;
    return this.ctx.storage.transactionSync(() => this.applyControl(context, command, tableRead?.table ?? null, runningRun));
  }

  /** Most-recent persisted section runs, including terminal rows, bounded to 32. */
  readSectionTestRuns(): { runId: string; testId: string; status: 'running' | 'read' | 'aborted'; startedAt: string; horizon: string }[] | null {
    try {
      const pointer = this.read(); if (!pointer) return [];
      const rows = this.ctx.storage.sql.exec<JsonRow>('SELECT run FROM zone_test_runs ORDER BY rowid DESC LIMIT 32').toArray();
      const result = [];
      for (const row of rows) {
        if (typeof row.run !== 'string' || new TextEncoder().encode(row.run).byteLength > ZONE_TEST_RUN_READ_MAX_BYTES) return null;
        const parsed = ZoneTestRunSchema.safeParse(JSON.parse(row.run));
        if (!parsed.success || parsed.data.clientId !== pointer.clientId) return null;
        const { runId, testId, status, startedAt, horizon } = parsed.data; result.push({ runId, testId, status, startedAt, horizon });
      }
      return result;
    } catch { return null; }
  }

  /**
   * Read one persisted zone-test run after a serialized control stop. This is
   * deliberately an observation: terminal reconciliation removed the pointer
   * reference, but the durable history row remains and no result service owns
   * a computed outcome yet.
   */
  readZoneTestRun(contextInput: unknown, requestInput: unknown): ZoneTestRunReadResult {
    const context = OperatorControlContextSchema.safeParse(contextInput);
    const request = ZoneTestRunReadRequestSchema.safeParse(requestInput);
    if (!context.success || !request.success || !ZoneTestReadClientIdSchema.safeParse(context.data?.clientId).success) {
      return this.zoneTestReadFailure('invalid_request');
    }
    if (context.data.role === 'merchant') return this.zoneTestReadFailure('forbidden');

    try {
      // This must remain an exact lookup. A reader never enumerates a store's
      // run history to find a record that happens to match.
      const row = this.ctx.storage.sql.exec<JsonRow>(
        'SELECT run FROM zone_test_runs WHERE run_id = ? LIMIT 1', request.data.runId,
      ).toArray()[0];
      if (row === undefined || row.run === null) return this.zoneTestReadFailure('not_found');

      const raw = String(row.run);
      if (new TextEncoder().encode(raw).byteLength > ZONE_TEST_RUN_READ_MAX_BYTES) return this.zoneTestReadFailure('unavailable');
      const run = ZoneTestRunSchema.safeParse(JSON.parse(raw));
      const pointer = this.read();
      // The object is selected by the bound client ID. Check both persisted
      // identities anyway so a corrupt foreign row is never disclosed.
      if (!run.success || pointer === null
        || pointer.clientId !== context.data.clientId
        || run.data.clientId !== context.data.clientId
        || run.data.runId !== request.data.runId) return this.zoneTestReadFailure('unavailable');

      const result: ZoneTestRunReadResult = {
        ok: true,
        clientId: context.data.clientId,
        run: run.data,
        result: { state: 'unavailable', reason: 'result_service_unavailable' },
      };
      return this.zoneTestReadResultFits(result) ? result : this.zoneTestReadFailure('unavailable');
    } catch {
      // Invalid JSON, invalid schema, or corrupt pointer persistence all fail
      // closed. A read must never repair or overwrite history.
      return this.zoneTestReadFailure('unavailable');
    }
  }

  /**
   * Protected start: the caller names only an immutable saved sample check. Core
   * re-loads the check, current run, table and publication-derived arm proof.
   */
  async startZoneTest(contextInput: unknown, requestInput: unknown): Promise<ControlResult> {
    const context = OperatorControlContextSchema.safeParse(contextInput);
    const request = ZoneTestStartRequestSchema.safeParse(requestInput);
    if (!context.success || !request.success) return this.controlRefusal(
      context.success ? context.data : { clientId: 'invalid', userId: 'invalid', sessionId: 'invalid', role: 'operator' },
      { action: 'programOff', requestId: 'invalid', expectedSnapshotId: null }, 'conflict',
    );
    if (context.data.role === 'merchant') return this.controlRefusal(context.data, { ...request.data, action: 'startZoneTest' }, 'operator_role_required');
    const binding = JSON.stringify(context.data), payload = JSON.stringify(request.data);
    const prior = this.ctx.storage.sql.exec<ZoneStartRow>('SELECT request_id, binding, payload, result FROM zone_test_start_operations WHERE request_id = ?', request.data.requestId).toArray()[0];
    if (prior) {
      if (prior.binding !== binding || prior.payload !== payload) return this.controlRefusal(context.data, { ...request.data, action: 'startZoneTest' }, 'request_conflict');
      if (prior.result !== null) return JSON.parse(prior.result) as ControlResult;
      return this.controlRefusal(context.data, { ...request.data, action: 'startZoneTest' }, 'zone_test_conflict');
    }
    const pointer = this.read();
    if (!pointer || pointer.clientId !== context.data.clientId || pointer.snapshotId !== request.data.expectedSnapshotId || pointer.program !== 'on' || pointer.programRun === null) {
      return this.controlRefusal(context.data, { ...request.data, action: 'startZoneTest' }, 'conflict');
    }
    const readDeadline = zoneTestDeadline();
    const [sampleRaw, run] = await Promise.all([
      readBoundedZoneTestObject(this.bindings.EDGE_R2, zoneTestSampleKey(context.data.clientId, request.data.sampleCheckId), readDeadline.signal),
      readRunningProgramRun(this.bindings, context.data.clientId, pointer.programRun.runId),
    ]).finally(() => readDeadline.settle());
    if (!sampleRaw || !run || run.runId !== pointer.programRun.runId) return this.controlRefusal(context.data, { ...request.data, action: 'startZoneTest' }, 'zone_sample_unavailable');
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sampleRaw)))].map(value => value.toString(16).padStart(2, '0')).join('');
    let sample;
    try { sample = ZoneTestSampleCheckSchema.safeParse(JSON.parse(sampleRaw)); }
    catch { return this.controlRefusal(context.data, { ...request.data, action: 'startZoneTest' }, 'zone_sample_invalid'); }
    if (!sample.success || sample.data.checkId !== request.data.sampleCheckId || hash !== request.data.expectedSampleDigest || sample.data.clientId !== context.data.clientId
      || sample.data.programRunId !== run.runId || sample.data.testId !== request.data.testId
      || sample.data.tableVersion !== pointer.tableVersion || Date.parse(sample.data.computedAt) > Date.now()
      || Date.parse(sample.data.sourceCutoff) > Date.parse(sample.data.computedAt)) {
      return this.controlRefusal(context.data, { ...request.data, action: 'startZoneTest' }, 'zone_sample_invalid');
    }
    const table = (await this.publishedTable(context.data.clientId)).table;
    if (!table || table.table.tableVersion !== pointer.tableVersion || table.renderedZoneTests.length === 0) return this.controlRefusal(context.data, { ...request.data, action: 'startZoneTest' }, 'unknown_table');
    const definition = table.table.zoneTests.find(candidate => candidate.testId === request.data.testId);
    const rendered = table.renderedZoneTests.find(candidate => candidate.testId === request.data.testId);
    if (!definition || !rendered || sample.data.pageType !== definition.pageType || sample.data.zoneId !== definition.zoneId
      || sample.data.definitionHash !== hashZoneTestDefinition(definition) || rendered.definitionHash !== sample.data.definitionHash
      || JSON.stringify(sample.data.treatmentByState) !== JSON.stringify(definition.treatmentByState)) {
      return this.controlRefusal(context.data, { ...request.data, action: 'startZoneTest' }, 'zone_sample_invalid');
    }
    const at = new Date().toISOString();
    return this.ctx.storage.transactionSync(() => {
      const raced = this.ctx.storage.sql.exec<ZoneStartRow>(
        'SELECT request_id, binding, payload, result FROM zone_test_start_operations WHERE request_id = ?', request.data.requestId,
      ).toArray()[0];
      if (raced) {
        if (raced.binding === binding && raced.payload === payload && raced.result !== null) return JSON.parse(raced.result) as ControlResult;
        return this.controlRefusal(context.data, { ...request.data, action: 'startZoneTest' }, 'request_conflict');
      }
      const latest = this.read();
      if (!latest || latest.snapshotId !== request.data.expectedSnapshotId || latest.program !== 'on' || latest.programRun?.runId !== run.runId || this.hasPendingTermination()) {
        return this.controlRefusal(context.data, { ...request.data, action: 'startZoneTest' }, 'conflict');
      }
      if (this.runs().some(existing => existing.runId === request.data.runId)) {
        return this.controlRefusal(context.data, { ...request.data, action: 'startZoneTest' }, 'zone_test_conflict');
      }
      // A delayed admission receives the complete sampled treatment duration;
      // it cannot shorten observation by reusing a stale absolute horizon.
      const sampledDuration = Date.parse(sample.data.horizon) - Date.parse(sample.data.computedAt);
      if (!Number.isFinite(sampledDuration) || sampledDuration <= 0) {
        return this.controlRefusal(context.data, { ...request.data, action: 'startZoneTest' }, 'zone_sample_invalid');
      }
      const admittedHorizon = new Date(Date.parse(at) + sampledDuration).toISOString();
      const result = startZoneTest(latest, request.data.testId, request.data.runId, `zone-test:${request.data.runId}`, admittedHorizon, {
        tables: [table], runs: this.runs(), publishedTableVersions: this.publishedVersions(),
      }, this.controlWrite(context.data.userId, at));
      if (!result.ok) return this.controlRefusal(context.data, { ...request.data, action: 'startZoneTest' }, 'zone_test_conflict');
      const admitted = result.zoneTestUpdates[0]!;
      admitted.admission = {
        tableVersion: table.table.tableVersion, contentHash: table.table.contentHash, programRunId: run.runId,
        pageType: definition.pageType, zoneId: definition.zoneId, treatmentByState: structuredClone(definition.treatmentByState),
        sampleCheckId: sample.data.checkId, sampleDigest: hash, alpha: sample.data.alpha, plannedZoneTests: sample.data.plannedZoneTests,
        allocation: 0.5, conversionWindowDays: run.conversionWindowDays, refundWindowDays: run.refundWindowDays,
        admittedBy: context.data.userId, admittedSessionId: context.data.sessionId,
      };
      this.writePointer(result.pointer); this.writeRun(admitted);
      const outcome: ControlResult = { ok: true, state: this.readControlState() };
      this.ctx.storage.sql.exec('INSERT INTO zone_test_start_operations (request_id, binding, payload, result) VALUES (?, ?, ?, ?)', request.data.requestId, binding, payload, JSON.stringify(outcome));
      this.writeControlAudit(context.data, { ...request.data, action: 'startZoneTest' }, 'applied', latest.snapshotId, result.pointer.snapshotId, this.readHold('program'));
      return outcome;
    });
  }

  read(): Pointer | null {
    const row = this.ctx.storage.sql.exec<PointerRow>(
      'SELECT pointer FROM pointer WHERE singleton = 1',
    ).toArray()[0];
    return row?.pointer === null || row?.pointer === undefined
      ? null
      : PointerSchema.parse(JSON.parse(row.pointer));
  }

  compareAndSet(expectedSnapshotId: string | null, next: Pointer): PointerCompareAndSetResult {
    const parsedNext = PointerSchema.parse(next);
    if (this.hasPendingTermination()) return { ok: false, reason: 'conflict' };
    const current = this.read();
    if ((current?.snapshotId ?? null) !== expectedSnapshotId) {
      return { ok: false, reason: 'conflict' };
    }

    this.ctx.storage.sql.exec(
      `INSERT INTO pointer (singleton, pointer)
       VALUES (1, ?)
       ON CONFLICT (singleton) DO UPDATE SET pointer = excluded.pointer`,
      JSON.stringify(parsedNext),
    );
    return { ok: true, pointer: parsedNext };
  }

  history(limit: number): OperatorAuditRow[] {
    const safeLimit = Math.max(0, Math.floor(limit));
    if (safeLimit === 0) return [];
    return this.ctx.storage.sql.exec<JsonRow>(
      'SELECT seq, row FROM operator_audit ORDER BY seq DESC LIMIT ?',
      safeLimit,
    ).toArray().map((row) => ({
      ...JSON.parse(String(row.row)) as Omit<OperatorAuditRow, 'seq'>,
      seq: Number(row.seq),
    }));
  }

  hasPendingTermination(): boolean {
    return this.ctx.storage.sql.exec<{ count: number }>(
      'SELECT COUNT(*) AS count FROM end_run_operations WHERE result IS NULL',
    ).one().count > 0;
  }

  hasPendingLaunch(): boolean {
    return this.ctx.storage.sql.exec<{ count: number }>(
      'SELECT COUNT(*) AS count FROM launch_operations WHERE result IS NULL',
    ).one().count > 0;
  }

  /** Terminal work waits for any unfinished report; only the final report may supply close evidence. */
  private hasUnresolvedProgramReport(runId: string): boolean {
    return this.ctx.storage.sql.exec<{ count: number }>(
      `SELECT COUNT(*) AS count FROM program_report_operations
       WHERE run_id = ? AND state IN ('reserved', 'frozen', 'computed', 'reconciling')`, runId,
    ).one().count > 0;
  }

  private hasTerminalForRun(runId: string): boolean {
    return this.ctx.storage.sql.exec<{ count: number }>(
      "SELECT COUNT(*) AS count FROM end_run_operations WHERE json_extract(intent, '$.runId') = ? AND (result IS NULL OR json_extract(result, '$.ok') = 1)", runId,
    ).one().count > 0;
  }

  private reportIntent(row: ProgramReportOperationRow): ProgramReportIntent | null {
    try {
      const raw = JSON.parse(row.intent) as ProgramReportIntent & { savedCutoff?: string | null; slotId?: string };
      const value: ProgramReportIntent = raw.target === 'final'
        ? { ...raw, savedCutoff: null, slotId: 'final' }
        : { ...raw, savedCutoff: raw.savedCutoff ?? row.saved_cutoff, slotId: raw.slotId ?? '' };
      return value.schemaVersion === 1 && (value.target === 'final' || value.target === 'monthly') && value.clientId && value.runId
        && value.requestId && value.requester?.userId && value.requester.sessionId && value.requester.role
        && value.admittedAt && value.jobId && value.reportId
        && (value.target === 'final' || (value.savedCutoff !== null && value.slotId === `monthly:${value.savedCutoff}`)) ? value : null;
    } catch { return null; }
  }

  private sameProgramReportUser(savedBinding: string, context: OperatorControlContext): boolean {
    try {
      const saved = OperatorControlContextSchema.parse(JSON.parse(savedBinding));
      return saved.clientId === context.clientId && saved.userId === context.userId
        && (context.role === 'operator' || context.role === 'principal');
    } catch { return false; }
  }

  private programReportResult(row: ProgramReportOperationRow, intent: ProgramReportIntent): ProgramReportReservation {
    const common = intent.target === 'final'
      ? { requestId: intent.requestId, runId: intent.runId, target: 'final' as const, jobId: intent.jobId, reportId: intent.reportId, admittedAt: intent.admittedAt }
      : { requestId: intent.requestId, runId: intent.runId, target: 'monthly' as const, savedCutoff: intent.savedCutoff!, slotId: intent.slotId, jobId: intent.jobId, reportId: intent.reportId, admittedAt: intent.admittedAt };
    if (row.state === 'reserved') return { ok: true, state: 'reserved', ...common };
    if (row.state === 'frozen' && intent.frozen) return { ok: true, state: 'frozen', ...common, asOf: intent.frozen.asOf, cutoff: intent.frozen.cutoff };
    if (row.state === 'computed' && row.envelope_digest) return { ok: true, state: 'computed', ...common, envelopeDigest: row.envelope_digest };
    if (row.state === 'reconciling' && row.envelope !== null) return { ok: true, state: 'reconciling', ...common };
    if (row.state === 'stored' && row.completion !== null) {
      try {
        const completion = ProgramReportCompletionSchema.parse(JSON.parse(row.completion));
        return { ok: true, state: 'stored', ...common, envelopeDigest: completion.envelopeDigest };
      } catch { return { ok: false, reason: 'program_report_completion_conflict' }; }
    }
    if (row.state === 'refused' && row.outcome !== null) {
      try { return JSON.parse(row.outcome) as ProgramReportReservation; }
      catch { return { ok: false, reason: 'program_report_prerequisite_invalid' }; }
    }
    return { ok: false, reason: 'program_report_prerequisite_invalid' };
  }

  private reportRow(requestId: string): ProgramReportOperationRow | undefined {
    return this.ctx.storage.sql.exec<ProgramReportOperationRow>(
      'SELECT request_id, saved_cutoff, binding, payload, intent, state, envelope, envelope_digest, completion, outcome FROM program_report_operations WHERE request_id = ?', requestId,
    ).toArray()[0];
  }

  private hasReportRequest(requestId: string): boolean {
    return this.ctx.storage.sql.exec<{ request_id: string }>(
      `SELECT request_id FROM program_report_operations WHERE request_id = ?
       UNION SELECT request_id FROM program_report_refusals WHERE request_id = ?`, requestId, requestId,
    ).toArray().length > 0;
  }

  /** Keep exact refusal replay without retaining three large input snapshots or
   * consuming an active-work inventory slot. This archive is an indexed ledger,
   * like control_requests; its historical rows are never loaded as an inventory. */
  private compactReportRefusals(): void {
    this.ctx.storage.sql.exec(`INSERT OR IGNORE INTO program_report_refusals (request_id,binding,payload,outcome)
      SELECT request_id,binding,payload,outcome FROM program_report_operations
      WHERE state = 'refused' AND outcome IS NOT NULL AND envelope IS NULL AND envelope_digest IS NULL AND completion IS NULL`);
    this.ctx.storage.sql.exec(`DELETE FROM program_report_operations
      WHERE state = 'refused' AND outcome IS NOT NULL AND envelope IS NULL AND envelope_digest IS NULL AND completion IS NULL
      AND EXISTS (SELECT 1 FROM program_report_refusals archived
        WHERE archived.request_id=program_report_operations.request_id AND archived.binding=program_report_operations.binding
        AND archived.payload=program_report_operations.payload AND archived.outcome=program_report_operations.outcome)`);
  }

  private refuseUncomputedProgramReport(context: OperatorControlContext, request: ReturnType<typeof ProgramReportRequestSchema.parse>, reason: Extract<ProgramReportRefusal, 'program_report_prerequisite_invalid' | 'program_report_not_mature'>): ProgramReportReservation {
    return this.ctx.storage.transactionSync(() => {
      const row = this.reportRow(request.requestId);
      const intent = row === undefined ? null : this.reportIntent(row);
      if (row === undefined || intent === null) return { ok: false, reason: 'program_report_prerequisite_invalid' };
      if (!this.sameProgramReportUser(row.binding, context) || row.payload !== JSON.stringify(request)) return { ok: false, reason: 'request_conflict' };
      if (!['reserved', 'frozen'].includes(row.state) || row.envelope !== null || row.envelope_digest !== null || row.completion !== null) return this.programReportResult(row, intent);
      const result: ProgramReportReservation = { ok: false, reason };
      this.ctx.storage.sql.exec("UPDATE program_report_operations SET state = 'refused', outcome = ? WHERE request_id = ?", JSON.stringify(result), request.requestId);
      return result;
    });
  }

  /** A settled read-only computation may fail before an envelope exists. Only
   * that pre-write phase can release its slot; an envelope can never be discarded. */
  refuseProgramReport(contextInput: unknown, requestInput: unknown, reasonInput: unknown): ProgramReportReservation {
    const context = OperatorControlContextSchema.parse(contextInput);
    const request = ProgramReportRequestSchema.parse(requestInput);
    if (reasonInput !== 'program_report_prerequisite_invalid' && reasonInput !== 'program_report_not_mature') return { ok: false, reason: 'program_report_prerequisite_invalid' };
    return this.refuseUncomputedProgramReport(context, request, reasonInput);
  }

  /**
   * Internal admission only. The browser has no route to this method; the caller
   * supplies only the strict request after Console-derived control context.
   */
  async reserveProgramReport(contextInput: unknown, requestInput: unknown): Promise<ProgramReportReservation> {
    const context = OperatorControlContextSchema.parse(contextInput);
    const request = ProgramReportRequestSchema.parse(requestInput);
    const binding = JSON.stringify(context), payload = JSON.stringify(request);
    const savedCutoff = request.target === 'monthly' ? request.savedCutoff : null;
    const slotId = programReportSlotId(request);
    const identities = await programReportIds(context.clientId, request.runId, request);
    return this.ctx.storage.transactionSync(() => {
      this.compactReportRefusals();
      const refused = this.ctx.storage.sql.exec<{ binding: string; payload: string; outcome: string }>(
        'SELECT binding,payload,outcome FROM program_report_refusals WHERE request_id = ?', request.requestId,
      ).toArray()[0];
      if (refused) return this.sameProgramReportUser(refused.binding, context) && refused.payload === payload
        ? JSON.parse(refused.outcome) as ProgramReportReservation : { ok: false, reason: 'request_conflict' };
      const prior = this.ctx.storage.sql.exec<ProgramReportOperationRow>(
        'SELECT request_id, saved_cutoff, binding, payload, intent, state, envelope, envelope_digest, completion, outcome FROM program_report_operations WHERE request_id = ?', request.requestId,
      ).toArray()[0];
      if (prior !== undefined) {
        const intent = this.reportIntent(prior);
        if (intent === null || !this.sameProgramReportUser(prior.binding, context) || prior.payload !== payload) return { ok: false, reason: 'request_conflict' };
        return this.programReportResult(prior, intent);
      }
      const claimedElsewhere = this.ctx.storage.sql.exec<{ request_id: string }>(
        `SELECT request_id FROM control_requests WHERE request_id = ?
         UNION SELECT request_id FROM end_run_operations WHERE request_id = ?
         UNION SELECT request_id FROM launch_operations WHERE request_id = ?`, request.requestId, request.requestId, request.requestId,
      ).toArray()[0];
      if (claimedElsewhere !== undefined) return { ok: false, reason: 'request_conflict' };
      if (context.role !== 'operator' && context.role !== 'principal') return { ok: false, reason: 'operator_role_required' };
      const pointer = this.read();
      if (pointer === null || pointer.clientId !== context.clientId || pointer.programRun?.runId !== request.runId) {
        return { ok: false, reason: 'program_report_prerequisite_invalid' };
      }
      if (this.hasPendingLaunch() || (request.target === 'final' && this.hasTerminalForRun(request.runId))) return { ok: false, reason: 'program_report_terminal_claimed' };
      if (this.ctx.storage.sql.exec<{ count: number }>('SELECT COUNT(*) AS count FROM program_report_operations').one().count >= PROGRAM_REPORT_JOURNAL_LIMITS.inventory) {
        return { ok: false, reason: 'program_report_prerequisite_invalid' };
      }
      const occupied = this.ctx.storage.sql.exec<{ request_id: string }>(
        "SELECT request_id FROM program_report_operations WHERE client_id = ? AND run_id = ? AND target = ? AND COALESCE(saved_cutoff, '') = COALESCE(?, '') AND state != 'refused'", context.clientId, request.runId, request.target, savedCutoff,
      ).toArray()[0];
      if (occupied !== undefined) return { ok: false, reason: 'report_slot_unavailable' };
      const admittedAt = new Date().toISOString();
      const intent: ProgramReportIntent = {
        schemaVersion: 1, clientId: context.clientId, runId: request.runId, requestId: request.requestId, target: request.target, savedCutoff, slotId,
        requester: { userId: context.userId, sessionId: context.sessionId, role: context.role }, admittedAt, jobId: identities.jobId, reportId: identities.reportId,
      };
      this.ctx.storage.sql.exec(
        `INSERT INTO program_report_operations
         (request_id, client_id, run_id, target, saved_cutoff, binding, payload, intent, state, envelope, envelope_digest, completion, outcome)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'reserved', NULL, NULL, NULL, NULL)`,
        request.requestId, context.clientId, request.runId, request.target, savedCutoff, binding, payload, JSON.stringify(intent),
      );
      return this.programReportResult(this.reportRow(request.requestId)!, intent);
    });
  }

  /** Freeze only service-loaded, hash-bound inputs. Exact raw snapshots are kept for replay. */
  async freezeProgramReport(contextInput: unknown, requestInput: unknown, materialInput: unknown): Promise<ProgramReportReservation> {
    const context = OperatorControlContextSchema.parse(contextInput);
    const request = ProgramReportRequestSchema.parse(requestInput);
    let protectedMaterial: Awaited<ReturnType<typeof parseProgramReportMaterial>>;
    try { protectedMaterial = await parseProgramReportMaterial(materialInput); }
    catch { return this.refuseUncomputedProgramReport(context, request, 'program_report_prerequisite_invalid'); }
    return this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql.exec<ProgramReportOperationRow>(
        'SELECT request_id, saved_cutoff, binding, payload, intent, state, envelope, envelope_digest, completion, outcome FROM program_report_operations WHERE request_id = ?', request.requestId,
      ).toArray()[0];
      if (row === undefined) return { ok: false, reason: 'program_report_prerequisite_invalid' };
      const intent = this.reportIntent(row);
      if (intent === null || !this.sameProgramReportUser(row.binding, context) || row.payload !== JSON.stringify(request)) return { ok: false, reason: 'request_conflict' };
      const { material, run, config, profile } = protectedMaterial;
      if (row.state !== 'reserved') {
        const frozen = intent.frozen;
        if (frozen && (frozen.runJSON !== material.runJSON || frozen.configJSON !== material.configJSON || frozen.profileJSON !== material.profileJSON
          || frozen.runDigest !== material.runDigest || frozen.configDigest !== material.configDigest || frozen.profileDigest !== material.profileDigest
          || frozen.buildVersion !== material.buildVersion)) return { ok: false, reason: 'request_conflict' };
        return this.programReportResult(row, intent);
      }
      const pointer = this.read();
      if (pointer === null || pointer.clientId !== intent.clientId || pointer.programRun?.runId !== intent.runId
        || this.hasTerminalForRun(intent.runId) || this.hasPendingLaunch()
        || run.clientId !== intent.clientId || run.runId !== intent.runId || run.status !== 'running'
        || config.clientId !== intent.clientId || profile.clientId !== intent.clientId
        || pointer.programRun.holdoutShare !== run.holdoutShare
        || Date.parse(material.observedAt) > Date.now()
        || Date.parse(profile.createdAt) > Date.parse(material.observedAt)
        || Date.parse(profile.approvedAt) > Date.parse(material.observedAt)) {
        const result: ProgramReportReservation = { ok: false, reason: 'program_report_prerequisite_invalid' };
        this.ctx.storage.sql.exec("UPDATE program_report_operations SET state = 'refused', outcome = ? WHERE request_id = ?", JSON.stringify(result), request.requestId);
        return result;
      }
      const horizonAt = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(run.horizon) ? `${run.horizon}T00:00:00.000Z` : run.horizon);
      const cutoffAt = intent.target === 'final' ? horizonAt : Date.parse(intent.savedCutoff!);
      if (intent.target === 'monthly' && run.reportCalendar === undefined) {
        const result: ProgramReportReservation = { ok: false, reason: 'planned_schedule_unresolved' };
        this.ctx.storage.sql.exec("UPDATE program_report_operations SET state = 'refused', outcome = ? WHERE request_id = ?", JSON.stringify(result), request.requestId);
        return result;
      }
      if (intent.target === 'monthly' && !run.reportCalendar!.monthlyCutoffs.includes(intent.savedCutoff!)) {
        const result: ProgramReportReservation = { ok: false, reason: 'report_slot_unavailable' };
        this.ctx.storage.sql.exec("UPDATE program_report_operations SET state = 'refused', outcome = ? WHERE request_id = ?", JSON.stringify(result), request.requestId);
        return result;
      }
      const asOfAt = cutoffAt + run.refundWindowDays * 86_400_000;
      if (!Number.isFinite(horizonAt) || !Number.isFinite(asOfAt) || horizonAt <= Date.parse(run.startedAt)) {
        const result: ProgramReportReservation = { ok: false, reason: 'program_report_prerequisite_invalid' };
        this.ctx.storage.sql.exec("UPDATE program_report_operations SET state = 'refused', outcome = ? WHERE request_id = ?", JSON.stringify(result), request.requestId);
        return result;
      }
      const asOf = new Date(asOfAt).toISOString();
      if (Date.parse(material.observedAt) < asOfAt) {
        const result: ProgramReportReservation = { ok: false, reason: 'program_report_not_mature' };
        this.ctx.storage.sql.exec("UPDATE program_report_operations SET state = 'refused', outcome = ? WHERE request_id = ?", JSON.stringify(result), request.requestId);
        return result;
      }
      const cutoff = new Date(cutoffAt).toISOString();
      const frozen: FrozenProgramReportMaterial = {
        requestId: intent.requestId, clientId: intent.clientId, runId: intent.runId, target: intent.target, savedCutoff: intent.savedCutoff, slotId: intent.slotId, jobId: intent.jobId, reportId: intent.reportId,
        admittedAt: intent.admittedAt, asOf, cutoff, runJSON: material.runJSON, configJSON: material.configJSON, profileJSON: material.profileJSON,
        runDigest: material.runDigest, configDigest: material.configDigest, profileDigest: material.profileDigest,
        configVersion: config.configVersion, profileId: profile.profileId, buildVersion: material.buildVersion, observedAt: material.observedAt,
      };
      const next: ProgramReportIntent = { ...intent, frozen };
      this.ctx.storage.sql.exec('UPDATE program_report_operations SET intent = ?, state = \'frozen\' WHERE request_id = ?', JSON.stringify(next), request.requestId);
      return this.programReportResult(this.reportRow(request.requestId)!, next);
    });
  }

  /** Service-only recovery read; no browser-facing binding exposes frozen raw snapshots. */
  readFrozenProgramReport(contextInput: unknown, requestInput: unknown): FrozenProgramReportMaterial | null {
    return this.readProgramReportWork(contextInput, requestInput)?.frozen ?? null;
  }

  /** Internal recovery read. It returns the original context, never a renewed session. */
  readProgramReportWork(contextInput: unknown, requestInput: unknown): ProgramReportWork | null {
    const context = OperatorControlContextSchema.parse(contextInput);
    const request = ProgramReportRequestSchema.parse(requestInput);
    return this.ctx.storage.transactionSync(() => {
      const row = this.reportRow(request.requestId);
      const intent = row === undefined ? null : this.reportIntent(row);
      if (row === undefined || intent === null || !this.sameProgramReportUser(row.binding, context) || row.payload !== JSON.stringify(request)) return null;
      try {
        return { context: OperatorControlContextSchema.parse(JSON.parse(row.binding)), frozen: intent.frozen ?? null, envelopeJSON: row.envelope, envelopeDigest: row.envelope_digest, state: row.state as ProgramReportWork['state'] };
      } catch { return null; }
    });
  }

  /** Timeout ambiguity never frees a final slot or terminal gate. */
  markReportReconciling(requestIdInput: unknown): ProgramReportReservation {
    const requestId = ProgramReportRequestSchema.options[0].shape.requestId.parse(requestIdInput);
    return this.ctx.storage.transactionSync(() => {
      const row = this.reportRow(requestId);
      if (row === undefined) return { ok: false, reason: 'program_report_prerequisite_invalid' };
      const intent = this.reportIntent(row);
      if (intent === null) return { ok: false, reason: 'program_report_prerequisite_invalid' };
      if ((row.state === 'computed' || row.state === 'reconciling') && row.envelope !== null && row.envelope_digest !== null) {
        this.ctx.storage.sql.exec("UPDATE program_report_operations SET state = 'reconciling' WHERE request_id = ?", requestId);
        return this.programReportResult(this.reportRow(requestId)!, intent);
      }
      if (row.state === 'reserved' || row.state === 'frozen') return { ok: false, reason: 'program_report_prerequisite_invalid' };
      return this.programReportResult(row, intent);
    });
  }

  /** Persist the exact computed report before its SQL owner attempts a write. */
  async freezeProgramReportEnvelope(contextInput: unknown, requestInput: unknown, envelopeJSON: unknown): Promise<ProgramReportReservation> {
    const context = OperatorControlContextSchema.parse(contextInput);
    const request = ProgramReportRequestSchema.parse(requestInput);
    let parsed: Awaited<ReturnType<typeof parseProgramReportEnvelope>>;
    try { parsed = await parseProgramReportEnvelope(envelopeJSON); }
    catch { return { ok: false, reason: 'program_report_prerequisite_invalid' }; }
    return this.ctx.storage.transactionSync(() => {
      const row = this.reportRow(request.requestId);
      const intent = row === undefined ? null : this.reportIntent(row);
      if (row === undefined || intent === null) return { ok: false, reason: 'program_report_prerequisite_invalid' };
      if (!this.sameProgramReportUser(row.binding, context) || row.payload !== JSON.stringify(request)) return { ok: false, reason: 'request_conflict' };
      if (row.state !== 'frozen' || !intent.frozen) {
        if (row.envelope === envelopeJSON && row.envelope_digest === parsed.envelopeDigest) return this.programReportResult(row, intent);
        return { ok: false, reason: 'program_report_completion_conflict' };
      }
      const { envelope } = parsed;
      const frozen = intent.frozen;
      if (envelope.jobId !== intent.jobId || envelope.reportId !== intent.reportId || envelope.requestId !== intent.requestId
        || envelope.target !== intent.target || envelope.savedCutoff !== intent.savedCutoff || envelope.slotId !== intent.slotId
        || envelope.requester.userId !== intent.requester.userId || envelope.requester.sessionId !== intent.requester.sessionId || envelope.requester.role !== intent.requester.role
        || envelope.admittedAt !== intent.admittedAt || envelope.runSnapshotJson !== frozen.runJSON || envelope.runDigest !== frozen.runDigest
        || envelope.computation.clientId !== intent.clientId || envelope.computation.runId !== intent.runId || envelope.computation.runDigest !== frozen.runDigest
        || envelope.computation.configDigest !== frozen.configDigest || envelope.computation.sourceProfileDigest !== frozen.profileDigest
        || envelope.computation.configVersion !== frozen.configVersion || envelope.computation.sourceProfileId !== frozen.profileId
        || envelope.computation.coreVersion !== frozen.buildVersion || envelope.computation.asOf !== frozen.asOf || envelope.computation.cutoff !== frozen.cutoff) {
        return { ok: false, reason: 'program_report_completion_conflict' };
      }
      this.ctx.storage.sql.exec("UPDATE program_report_operations SET state = 'computed', envelope = ?, envelope_digest = ? WHERE request_id = ?", envelopeJSON, parsed.envelopeDigest, request.requestId);
      return this.programReportResult(this.reportRow(request.requestId)!, intent);
    });
  }

  /** Internal SQL-completion receipt. Stored receipts are immutable and exact-replay only. */
  completeProgramReport(receiptInput: unknown): ProgramReportReservation {
    const receipt = ProgramReportCompletionSchema.parse(receiptInput) as ProgramReportCompletion;
    return this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql.exec<ProgramReportOperationRow>(
        'SELECT request_id, saved_cutoff, binding, payload, intent, state, envelope, envelope_digest, completion, outcome FROM program_report_operations WHERE request_id = (SELECT request_id FROM program_report_operations WHERE client_id = ? AND run_id = ? AND target = ? AND COALESCE(saved_cutoff, \'\') = COALESCE(?, \'\') AND state != \'refused\' LIMIT 1)',
        receipt.clientId, receipt.runId, receipt.target, receipt.target === 'monthly' ? receipt.savedCutoff : null,
      ).toArray()[0];
      if (row === undefined) return { ok: false, reason: 'program_report_prerequisite_invalid' };
      const intent = this.reportIntent(row);
      if (intent === null || intent.jobId !== receipt.jobId || intent.reportId !== receipt.reportId || intent.clientId !== receipt.clientId || intent.runId !== receipt.runId
        || intent.target !== receipt.target || intent.savedCutoff !== (receipt.target === 'monthly' ? receipt.savedCutoff : null)
        || intent.slotId !== (receipt.target === 'monthly' ? receipt.slotId : 'final')
        || receipt.sqlRowId !== receipt.reportId || receipt.reportId !== receipt.jobId || row.envelope_digest !== receipt.envelopeDigest || row.envelope === null) {
        return { ok: false, reason: 'program_report_completion_conflict' };
      }
      if (row.state === 'stored') {
        return row.completion === JSON.stringify(receipt) ? this.programReportResult(row, intent) : { ok: false, reason: 'program_report_completion_conflict' };
      }
      if (row.state !== 'computed' && row.state !== 'reconciling') return { ok: false, reason: 'program_report_prerequisite_invalid' };
      this.ctx.storage.sql.exec("UPDATE program_report_operations SET state = 'stored', completion = ? WHERE request_id = ?", JSON.stringify(receipt), intent.requestId);
      return this.programReportResult(this.reportRow(intent.requestId)!, intent);
    });
  }

  /** A short durable reservation; no network or R2 I/O is held in this DO. */
  reserveLaunch(contextInput: unknown, requestInput: unknown): LaunchReservation {
    const context = OperatorControlContextSchema.parse(contextInput);
    const request = ProgramLaunchEvidenceRequestSchema.parse(requestInput);
    const binding = JSON.stringify(context), payload = JSON.stringify(request);
    return this.ctx.storage.transactionSync(() => {
      const prior = this.ctx.storage.sql.exec<LaunchOperationRow>(
        'SELECT request_id, binding, payload, intent, result FROM launch_operations WHERE request_id = ?', request.requestId,
      ).toArray()[0];
      if (prior !== undefined) return this.replayLaunch(context, request, prior, binding, payload);
      if (this.hasReportRequest(request.requestId)) {
        return { ok: false, reason: 'request_conflict' };
      }
      const existing = this.read();
      if (existing !== null && existing.clientId !== context.clientId) return this.launchRefusal(context, request, 'conflict');
      if (context.role !== 'principal') return this.launchRefusal(context, request, 'principal_role_required');
      if (this.hasPendingTermination() || this.hasPendingLaunch()) return this.launchRefusal(context, request, 'launch_coordination_unavailable');
      const hold = this.readHold('program') ?? (existing === null ? { state: 'clear' } : { state: 'unknown' });
      if (hold.state === 'unknown' || (hold.state === 'held' && hold.approval === null)) return this.launchRefusal(context, request, 'merchant_approval_required');
      if (existing === null || existing.snapshotId !== request.expectedSnapshotId || existing.tableVersion === null) return this.launchRefusal(context, request, 'conflict');
      if (existing.program !== 'off' || existing.programRun !== null) return this.launchRefusal(context, request, 'program_already_running');
      const intent: LaunchIntent = {
        clientId: context.clientId, requestId: request.requestId, request, actor: context.userId,
        sessionId: context.sessionId, savedAt: new Date().toISOString(), snapshotId: existing.snapshotId,
        tableVersion: existing.tableVersion, hold,
      };
      this.ctx.storage.sql.exec(
        'INSERT INTO launch_operations (request_id, binding, payload, intent, result) VALUES (?, ?, ?, ?, NULL)',
        request.requestId, binding, payload, JSON.stringify(intent),
      );
      return { ok: true, state: 'reserved' };
    });
  }

  /** Freeze server-derived evidence once after the bounded prerequisite read. */
  freezeLaunch(contextInput: unknown, requestInput: unknown, materialInput: unknown): LaunchFrozen {
    const context = OperatorControlContextSchema.parse(contextInput);
    const request = ProgramLaunchEvidenceRequestSchema.parse(requestInput);
    const material = materialInput as ProgramLaunchEvidenceResult;
    const binding = JSON.stringify(context), payload = JSON.stringify(request);
    return this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql.exec<LaunchOperationRow>(
        'SELECT request_id, binding, payload, intent, result FROM launch_operations WHERE request_id = ?', request.requestId,
      ).toArray()[0];
      if (row === undefined) return this.launchRefusal(context, request, 'launch_coordination_unavailable');
      const replay = this.replayLaunch(context, request, row, binding, payload);
      if (!replay.ok || replay.state !== 'reserved') return replay;
      const intent = this.launchIntent(row);
      if (intent === null || !material || material.ok !== true || material.observation !== 'not_durable_launch_admission') return this.launchRefusal(context, request, 'prerequisite_invalid', row);
      const current = this.read();
      const hold = this.readHold('program') ?? { state: 'unknown' };
      if (current === null || current.clientId !== intent.clientId || current.snapshotId !== intent.snapshotId
        || current.tableVersion !== intent.tableVersion || current.program !== 'off' || current.programRun !== null
        || JSON.stringify(hold) !== JSON.stringify(intent.hold) || this.hasPendingTermination()) {
        return this.launchRefusal(context, request, 'stale', row);
      }
      if (material.requestId !== request.requestId || material.runId !== request.runId || material.checkId !== request.expectedCheckId
        || material.configVersion !== request.expectedConfigVersion || material.pointer.snapshotId !== intent.snapshotId
        || material.pointer.tableVersion !== intent.tableVersion) return this.launchRefusal(context, request, 'stale', row);
      let run: ProgramRun;
      try {
        run = programRunFromCheck(material.check, {
          runId: request.runId, startedAt: intent.savedAt,
          conversionWindowDays: material.windows.conversionWindowDays,
          refundWindowDays: material.windows.refundWindowDays,
          launchedBy: intent.actor,
          timeZone: material.calendar.timeZone,
        });
      } catch { return this.launchRefusal(context, request, 'prerequisite_invalid', row); }
      const receipt = JSON.stringify({ schemaVersion: 1, request, requester: { clientId: intent.clientId, userId: intent.actor, sessionId: intent.sessionId, role: 'principal' }, savedAt: intent.savedAt, snapshot: { snapshotId: intent.snapshotId, tableVersion: intent.tableVersion }, hold: intent.hold, evidence: { checkId: material.checkId, check: material.check, configVersion: material.configVersion, config: material.config, configDigest: material.configDigest, profileId: material.profileId, profileDigest: material.profileDigest, windows: material.windows, calendar: material.calendar, joins: material.joins, orderSource: material.orderSource, observedAt: material.observedAt }, run });
      const frozen: LaunchIntent = { ...intent, run, receipt };
      this.ctx.storage.sql.exec('UPDATE launch_operations SET intent = ? WHERE request_id = ?', JSON.stringify(frozen), request.requestId);
      return { ok: true, state: 'frozen', run, receipt };
    });
  }

  /** The R2 run/status/receipt already exist before this short atomic pointer commit. */
  completeLaunch(contextInput: unknown, requestInput: unknown): ProgramLaunchActionResult {
    const context = OperatorControlContextSchema.parse(contextInput);
    const request = ProgramLaunchEvidenceRequestSchema.parse(requestInput);
    const binding = JSON.stringify(context), payload = JSON.stringify(request);
    return this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql.exec<LaunchOperationRow>(
        'SELECT request_id, binding, payload, intent, result FROM launch_operations WHERE request_id = ?', request.requestId,
      ).toArray()[0];
      if (row === undefined) return this.launchRefusal(context, request, 'launch_coordination_unavailable');
      if (row.result !== null) return this.replayLaunch(context, request, row, binding, payload) as ProgramLaunchActionResult;
      // Check ownership before every branch that could settle the operation,
      // including an intent that has not reached the frozen state yet.
      if (!this.sameLaunchUser(row.binding, context) || row.payload !== payload) return { ok: false, reason: 'request_conflict' };
      const intent = this.launchIntent(row);
      if (intent === null || intent.run === undefined || intent.receipt === undefined) return this.launchRefusal(context, request, 'launch_coordination_unavailable', row);
      const current = this.read(), hold = this.readHold('program') ?? { state: 'unknown' };
      if (current === null || current.clientId !== intent.clientId || current.snapshotId !== intent.snapshotId
        || current.tableVersion !== intent.tableVersion || current.program !== 'off' || current.programRun !== null
        || JSON.stringify(hold) !== JSON.stringify(intent.hold) || this.hasPendingTermination()) return this.launchRefusal(context, request, 'stale', row);
      const launched = launchProgram(current, intent.run, this.controlWrite(intent.actor, intent.savedAt));
      if (!launched.ok) return this.launchRefusal(context, request, 'conflict', row);
      this.writePointer(launched.pointer);
      this.writeAudit({ clientId: intent.clientId, at: intent.savedAt, actor: intent.actor, action: 'launch', args: { requestId: intent.requestId, runId: intent.run.runId, checkId: intent.run.checkId, sessionId: intent.sessionId, configVersion: intent.request.expectedConfigVersion, tableVersion: intent.tableVersion }, fromSnapshotId: current.snapshotId, toSnapshotId: launched.pointer.snapshotId, outcome: 'applied' });
      const result: ProgramLaunchActionResult = { ok: true, runId: intent.run.runId, state: 'applied', pointerSnapshotId: launched.pointer.snapshotId };
      this.ctx.storage.sql.exec('UPDATE launch_operations SET result = ? WHERE request_id = ?', JSON.stringify(result), request.requestId);
      return result;
    });
  }

  /** Terminal prerequisite refusals release exactly the authenticated reservation. */
  refuseLaunch(contextInput: unknown, requestInput: unknown, reasonInput: unknown): ProgramLaunchActionResult {
    const context = OperatorControlContextSchema.parse(contextInput);
    const request = ProgramLaunchEvidenceRequestSchema.parse(requestInput);
    const allowed = new Set<Extract<ProgramLaunchActionResult, { ok: false }>['reason']>([
      'invalid_request', 'principal_role_required', 'stale', 'prerequisite_missing', 'prerequisite_invalid',
      'merchant_approval_required', 'join_not_proven', 'program_already_running', 'conflict',
    ]);
    const reason = allowed.has(reasonInput as never) ? reasonInput as Extract<ProgramLaunchActionResult, { ok: false }>['reason'] : 'prerequisite_invalid';
    const payload = JSON.stringify(request);
    return this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql.exec<LaunchOperationRow>(
        'SELECT request_id, binding, payload, intent, result FROM launch_operations WHERE request_id = ?', request.requestId,
      ).toArray()[0];
      if (row === undefined) return { ok: false, reason: 'launch_coordination_unavailable' };
      // Do not mutate someone else's operation, including through its audit trail.
      if (!this.sameLaunchUser(row.binding, context) || row.payload !== payload) return { ok: false, reason: 'request_conflict' };
      if (row.result !== null) return this.replayLaunch(context, request, row, JSON.stringify(context), payload) as ProgramLaunchActionResult;
      return this.launchRefusal(context, request, reason, row);
    });
  }

  publish(clientId: string, table: StoredPointerTable, actor: string): PointerOperationResult {
    void clientId; void table; void actor;
    return { ok: false, reason: 'verified_control_required' };
  }

  rollback(clientId: string, table: StoredPointerTable, actor: string): PointerOperationResult {
    void clientId; void table; void actor;
    return { ok: false, reason: 'verified_control_required' };
  }

  readPublicationReceipt(publicationId: string): PublicationReceipt | null {
    const row = this.ctx.storage.sql.exec<{ receipt: string }>(
      'SELECT receipt FROM publication_receipts WHERE publication_id = ? LIMIT 1', publicationId,
    ).toArray()[0];
    if (row === undefined) return null;
    try { return PublicationReceiptSchema.parse(JSON.parse(row.receipt)); }
    catch { return null; }
  }

  /** The receipt's verified arm proof is immutable state, never caller input. */
  readPublishedZoneTestEvidence(publicationId: string): import('../../publication/operation.js').PublicationZoneTestEvidence {
    const row = this.ctx.storage.sql.exec<PublishedZoneEvidenceRow>(
      'SELECT publication_id, rendered FROM published_zone_test_evidence WHERE publication_id = ?', publicationId,
    ).toArray()[0];
    if (row === undefined) return { ok: false, reason: 'missing' };
    let value: unknown;
    try { value = JSON.parse(row.rendered); }
    catch { return { ok: false, reason: 'invalid' }; }
    const parsed = PublicationAdmissionSchema.shape.renderedZoneTests.safeParse(value);
    return parsed.success ? { ok: true, evidence: parsed.data } : { ok: false, reason: 'invalid' };
  }

  /** Immutable journal page; cursor is private storage rowid and never an authorization claim. */
  readPublicationHistory(limitInput: number, cursorInput?: number): { entries: PublicationHistoryEntry[]; nextCursor: number | null } | null {
    const limit = Number.isInteger(limitInput) && limitInput > 0 && limitInput <= PROTECTED_READER_LIMIT ? limitInput : 0;
    const cursor = cursorInput === undefined ? null : (Number.isInteger(cursorInput) && cursorInput > 0 ? cursorInput : 0);
    if (limit === 0 || cursor === 0) return null;
    const rows = cursor === null
      ? this.ctx.storage.sql.exec<{ rowid: number; receipt: string }>('SELECT rowid, receipt FROM publication_receipts ORDER BY rowid DESC LIMIT ?', limit + 1).toArray()
      : this.ctx.storage.sql.exec<{ rowid: number; receipt: string }>('SELECT rowid, receipt FROM publication_receipts WHERE rowid < ? ORDER BY rowid DESC LIMIT ?', cursor, limit + 1).toArray();
    const entries: PublicationHistoryEntry[] = [];
    for (const row of rows.slice(0, limit)) {
      try {
        const receipt = PublicationReceiptSchema.parse(JSON.parse(row.receipt));
        const entry = PublicationHistoryEntrySchema.safeParse({ publicationId: receipt.publicationId, action: receipt.action, targetPublicationId: receipt.targetPublicationId, appliedAt: receipt.appliedAt, source: receipt.review.render.source, review: { reviewId: receipt.review.reviewId, renderRequestId: receipt.review.render.renderRequestId, evidenceDigest: receipt.review.render.evidenceDigest } });
        if (!entry.success) return null; entries.push(entry.data);
      } catch { return null; }
    }
    const last = rows[Math.min(limit, rows.length) - 1];
    return { entries, nextCursor: rows.length > limit && last ? last.rowid : null };
  }

  reservePublication(input: PublicationAdmission): PublicationReservation {
    const parsed = PublicationAdmissionSchema.safeParse(input);
    if (!parsed.success) {
      const context = OperatorControlContextSchema.safeParse((input as { actor?: unknown })?.actor);
      const command = CoreControlCommandSchema.safeParse((input as { command?: unknown })?.command);
      if (context.success && command.success) return this.controlRefusal(context.data, command.data, 'publication_evidence_invalid') as Extract<ControlResult, { ok: false }>;
      throw new TypeError('invalid publication admission');
    }
    const admission = parsed.data;
    const { actor, command, review, table } = admission;
    if (actor.role === 'merchant' || actor.clientId !== review.render.source.clientId
      || table.clientId !== actor.clientId || table.tableVersion !== review.render.source.tableVersion
      || table.contentHash !== review.render.source.contentHash) {
      return this.controlRefusal(actor, command, actor.role === 'merchant' ? 'operator_role_required' : 'publication_source_invalid') as Extract<ControlResult, { ok: false }>;
    }
    if (command.action === 'publish') {
      if (command.reviewId !== review.reviewId || !samePublicationSource(command.source, review.render.source)
        || !reviewQualifiesRender(review, { source: command.source, renderRequestId: review.render.renderRequestId, evidenceDigest: review.render.evidenceDigest })) {
        return this.controlRefusal(actor, command, 'publication_review_invalid') as Extract<ControlResult, { ok: false }>;
      }
    } else {
      const target = this.readPublicationReceipt(command.publicationId);
      if (target === null || target.toPointer.clientId !== actor.clientId
        || target.publicationId !== command.publicationId
        || JSON.stringify(target.review) !== JSON.stringify(review)
        || !samePublicationSource(target.review.render.source, review.render.source)) {
        return this.controlRefusal(actor, command, 'publication_not_applied') as Extract<ControlResult, { ok: false }>;
      }
    }

    const payload = JSON.stringify(command);
    return this.ctx.storage.transactionSync((): PublicationReservation => {
      const preflight = this.ctx.storage.sql.exec<PublicationPreflightRefusalRow>(
        'SELECT user_id, request_id, payload, result FROM publication_preflight_refusals WHERE request_id = ?',
        command.requestId,
      ).toArray()[0];
      if (preflight !== undefined) {
        if (preflight.user_id !== actor.userId || preflight.payload !== payload) {
          return this.controlRefusal(actor, command, 'request_conflict') as Extract<ControlResult, { ok: false }>;
        }
        try { return JSON.parse(preflight.result) as Extract<ControlResult, { ok: false }>; }
        catch { return this.controlRefusal(actor, command, 'publication_evidence_invalid') as Extract<ControlResult, { ok: false }>; }
      }
      const prior = this.ctx.storage.sql.exec<PublicationOperationRow>(
        'SELECT user_id, request_id, payload, intent, publication_id, result FROM publication_operations WHERE request_id = ?',
        command.requestId,
      ).toArray()[0];
      if (prior !== undefined) {
        if (prior.user_id !== actor.userId || prior.payload !== payload) return this.controlRefusal(actor, command, 'request_conflict') as Extract<ControlResult, { ok: false }>;
        if (prior.result !== null) {
          const result = JSON.parse(prior.result) as ControlResult;
          const receipt = this.readPublicationReceipt(prior.publication_id);
          return result.ok && receipt !== null
            ? { ok: true, state: 'applied', publicationId: prior.publication_id, receipt, result }
            : result as Extract<ControlResult, { ok: false }>;
        }
        return { ok: true, state: 'reserved', publicationId: prior.publication_id };
      }
      const priorPointer = this.read();
      const publicationId = crypto.randomUUID();
      const intent: PublicationIntent = {
        admission,
        publicationId,
        admittedAt: new Date().toISOString(),
        priorLive: {
          tableVersion: priorPointer?.tableVersion ?? null,
          publicationId: priorPointer?.publication?.publicationId ?? null,
        },
      };
      this.ctx.storage.sql.exec(
        'INSERT INTO publication_operations (user_id, request_id, payload, intent, publication_id, result) VALUES (?, ?, ?, ?, ?, NULL)',
        actor.userId, command.requestId, payload, JSON.stringify(intent), publicationId,
      );
      return { ok: true, state: 'reserved', publicationId };
    });
  }

  /**
   * Durable, request-bound storage status. It is deliberately separate from
   * publication receipts: an R2 copy alone never creates a live publication.
   */
  /** Read a terminal result without depending on current review or artifact availability. */
  readPublicationResult(currentActor: OperatorControlContext, rawCommand: PublicationControlCommand): ControlResult | null {
    const actor = OperatorControlContextSchema.parse(currentActor);
    const command = PublicationControlCommandSchema.parse(rawCommand);
    const recovery = this.readPublicationRecovery(actor, command);
    if (recovery.outcome === 'unknown') return null;
    const row = this.ctx.storage.sql.exec<{ result: string | null }>(
      'SELECT result FROM publication_operations WHERE request_id = ?', command.requestId,
    ).toArray()[0] ?? this.ctx.storage.sql.exec<{ result: string | null }>(
      'SELECT result FROM publication_preflight_refusals WHERE request_id = ?', command.requestId,
    ).toArray()[0];
    if (!row?.result) return null;
    try { return JSON.parse(row.result) as ControlResult; } catch { return null; }
  }

  readPublicationRecovery(currentActor: OperatorControlContext, rawCommand: PublicationControlCommand): PublicationRecoveryResult {
    const actor = OperatorControlContextSchema.parse(currentActor);
    const command = PublicationControlCommandSchema.parse(rawCommand);
    const unknown = (): PublicationRecoveryResult => ({
      outcome: 'unknown', requestId: command.requestId, command,
      savedTableVersion: null, priorLive: { tableVersion: null, publicationId: null },
    });
    if (actor.role === 'merchant') return unknown();
    return this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql.exec<PublicationOperationRow>(
        'SELECT user_id, request_id, payload, intent, publication_id, result FROM publication_operations WHERE request_id = ?',
        command.requestId,
      ).toArray()[0];
      // Deliberately indistinguishable from absent: a caller cannot probe a
      // different publisher's request ID or command payload.
      if (row === undefined) {
        const preflight = this.ctx.storage.sql.exec<PublicationPreflightRefusalRow>(
          'SELECT user_id, request_id, payload, result FROM publication_preflight_refusals WHERE request_id = ?',
          command.requestId,
        ).toArray()[0];
        if (preflight === undefined || preflight.user_id !== actor.userId || preflight.payload !== JSON.stringify(command)) return unknown();
        try {
          const result = JSON.parse(preflight.result) as { ok?: unknown; reason?: unknown };
          return result.ok === false && typeof result.reason === 'string'
            ? { outcome: 'refused_before_storage', requestId: command.requestId, command, savedTableVersion: null,
              priorLive: { tableVersion: null, publicationId: null }, reason: result.reason }
            : unknown();
        } catch { return unknown(); }
      }
      if (row.user_id !== actor.userId || row.payload !== JSON.stringify(command)) return unknown();
      let intent: PublicationIntent;
      try {
        const saved = JSON.parse(row.intent) as Partial<PublicationIntent>;
        intent = {
          admission: PublicationAdmissionSchema.parse(saved.admission),
          publicationId: row.publication_id,
          admittedAt: typeof saved.admittedAt === 'string' ? saved.admittedAt : (() => { throw new TypeError('invalid admitted time'); })(),
          priorLive: saved.priorLive && typeof saved.priorLive === 'object'
            && typeof saved.priorLive.tableVersion !== 'undefined' && typeof saved.priorLive.publicationId !== 'undefined'
            ? { tableVersion: typeof saved.priorLive.tableVersion === 'string' ? saved.priorLive.tableVersion : null, publicationId: typeof saved.priorLive.publicationId === 'string' ? saved.priorLive.publicationId : null }
            : { tableVersion: null, publicationId: null },
        };
      } catch { return unknown(); }
      if (intent.admission.actor.clientId !== actor.clientId || intent.admission.actor.userId !== actor.userId) return unknown();
      const saved = this.ctx.storage.sql.exec<PublicationSavedRow>(
        'SELECT request_id, saved FROM publication_saved_operations WHERE request_id = ?', command.requestId,
      ).toArray()[0];
      let verifiedSaved = false;
      if (saved !== undefined && command.action === 'publish') {
        try {
          const marker = JSON.parse(saved.saved) as { tableVersion?: unknown; savedAt?: unknown };
          verifiedSaved = marker.tableVersion === command.source.tableVersion
            && typeof marker.savedAt === 'string' && Number.isFinite(Date.parse(marker.savedAt));
        } catch { /* ambiguous marker stays unknown */ }
      }
      const attempted = this.ctx.storage.sql.exec<PublicationStorageAttemptRow>(
        'SELECT request_id, attempted FROM publication_storage_attempts WHERE request_id = ?', command.requestId,
      ).toArray()[0];
      let storageAttempted = false;
      let attemptMarkerInvalid = false;
      if (attempted !== undefined && command.action === 'publish') {
        try {
          const marker = JSON.parse(attempted.attempted) as { attemptedAt?: unknown };
          storageAttempted = typeof marker.attemptedAt === 'string' && Number.isFinite(Date.parse(marker.attemptedAt));
          attemptMarkerInvalid = !storageAttempted;
        } catch { attemptMarkerInvalid = true; }
      }
      const base = {
        requestId: command.requestId,
        command,
        savedTableVersion: verifiedSaved && command.action === 'publish' ? command.source.tableVersion : null,
        priorLive: intent.priorLive,
      };
      if (row.result === null) return !verifiedSaved
        ? { outcome: 'unknown', ...base }
        : { outcome: 'saved_but_not_live', ...base, retryable: true };
      try {
        const result = JSON.parse(row.result) as { ok?: unknown; reason?: unknown };
        if (result.ok === true) return { outcome: 'applied', ...base };
        if (result.ok === false && typeof result.reason === 'string') {
          if (verifiedSaved) return { outcome: 'saved_but_not_live', ...base, retryable: false, terminalReason: result.reason };
          // A durable attempt marker means R2 may have accepted bytes before
          // its acknowledgement or exact reread failed. A corrupt marker is
          // equally ambiguous; neither can honestly be called pre-storage.
          if (storageAttempted || attemptMarkerInvalid || saved !== undefined) return { outcome: 'unknown', ...base };
          return { outcome: 'refused_before_storage', ...base, reason: result.reason };
        }
      } catch { /* corrupt terminal rows are never treated as no-op success */ }
      return { outcome: 'unknown', ...base };
    });
  }

  /** A no-storage terminal journal for review/evidence/source preflight. */
  recordPreflightPublicationRefusal(
    currentActor: OperatorControlContext,
    rawCommand: PublicationControlCommand,
    reason: Extract<ControlResult, { ok: false }>['reason'],
  ): ControlResult | null {
    const actor = OperatorControlContextSchema.parse(currentActor);
    const command = PublicationControlCommandSchema.parse(rawCommand);
    if (actor.role === 'merchant') return this.controlRefusal(actor, command, 'operator_role_required');
    const payload = JSON.stringify(command);
    return this.ctx.storage.transactionSync(() => {
      const operation = this.ctx.storage.sql.exec<PublicationOperationRow>(
        'SELECT user_id, request_id, payload, intent, publication_id, result FROM publication_operations WHERE request_id = ?', command.requestId,
      ).toArray()[0];
      if (operation !== undefined) {
        if (operation.user_id !== actor.userId || operation.payload !== payload) return this.controlRefusal(actor, command, 'request_conflict');
        if (operation.result === null) return null;
        try { return JSON.parse(operation.result) as ControlResult; }
        catch { return this.controlRefusal(actor, command, 'publication_evidence_invalid'); }
      }
      const existing = this.ctx.storage.sql.exec<PublicationPreflightRefusalRow>(
        'SELECT user_id, request_id, payload, result FROM publication_preflight_refusals WHERE request_id = ?', command.requestId,
      ).toArray()[0];
      if (existing !== undefined) {
        if (existing.user_id !== actor.userId || existing.payload !== payload) return this.controlRefusal(actor, command, 'request_conflict');
        try { return JSON.parse(existing.result) as ControlResult; }
        catch { return this.controlRefusal(actor, command, 'publication_evidence_invalid'); }
      }
      const result = this.controlRefusal(actor, command, reason);
      this.ctx.storage.sql.exec(
        'INSERT INTO publication_preflight_refusals (user_id, request_id, payload, result) VALUES (?, ?, ?, ?)',
        actor.userId, command.requestId, payload, JSON.stringify(result),
      );
      return result;
    });
  }

  /** Persisted before R2 is called: an unacknowledged put cannot be called unsaved. */
  markPublicationStorageAttempt(currentActor: OperatorControlContext, rawCommand: PublicationControlCommand): void {
    const actor = OperatorControlContextSchema.parse(currentActor);
    const command = PublicationControlCommandSchema.parse(rawCommand);
    if (command.action !== 'publish' || actor.role === 'merchant') return;
    this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql.exec<PublicationOperationRow>(
        'SELECT user_id, request_id, payload, intent, publication_id, result FROM publication_operations WHERE request_id = ?', command.requestId,
      ).toArray()[0];
      if (row !== undefined && row.user_id === actor.userId && row.payload === JSON.stringify(command) && row.result === null) {
        this.ctx.storage.sql.exec(
          'INSERT OR IGNORE INTO publication_storage_attempts (request_id, attempted) VALUES (?, ?)',
          command.requestId, JSON.stringify({ attemptedAt: new Date().toISOString() }),
        );
      }
    });
  }

  /** Records only an exact R2 reread that Core performed after a successful copy. */
  markPublicationSaved(currentActor: OperatorControlContext, rawCommand: PublicationControlCommand): PublicationRecoveryResult {
    const actor = OperatorControlContextSchema.parse(currentActor);
    const command = PublicationControlCommandSchema.parse(rawCommand);
    if (command.action !== 'publish' || actor.role === 'merchant') return this.readPublicationRecovery(actor, command);
    this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql.exec<PublicationOperationRow>(
        'SELECT user_id, request_id, payload, intent, publication_id, result FROM publication_operations WHERE request_id = ?',
        command.requestId,
      ).toArray()[0];
      if (row !== undefined && row.user_id === actor.userId && row.payload === JSON.stringify(command) && row.result === null) {
        this.ctx.storage.sql.exec(
          'INSERT OR IGNORE INTO publication_saved_operations (request_id, saved) VALUES (?, ?)',
          command.requestId, JSON.stringify({ tableVersion: command.source.tableVersion, savedAt: new Date().toISOString() }),
        );
      }
    });
    return this.readPublicationRecovery(actor, command);
  }

  completePublication(currentActor: OperatorControlContext, rawCommand: PublicationControlCommand): ControlResult {
    const actor = OperatorControlContextSchema.parse(currentActor);
    const command = CoreControlCommandSchema.parse(rawCommand);
    if (command.action !== 'publish' && command.action !== 'rollback') throw new TypeError('publication command required');
    if (actor.role === 'merchant') return this.controlRefusal(actor, command, 'operator_role_required');
    const payload = JSON.stringify(command);
    return this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql.exec<PublicationOperationRow>(
        'SELECT user_id, request_id, payload, intent, publication_id, result FROM publication_operations WHERE request_id = ?',
        command.requestId,
      ).toArray()[0];
      if (row === undefined) return this.controlRefusal(actor, command, 'verified_control_required');
      if (row.user_id !== actor.userId || row.payload !== payload) return this.controlRefusal(actor, command, 'request_conflict');
      if (row.result !== null) return JSON.parse(row.result) as ControlResult;
      let intent: PublicationIntent;
      try {
        const saved = JSON.parse(row.intent) as Partial<PublicationIntent>;
        intent = {
          admission: PublicationAdmissionSchema.parse(saved.admission),
          publicationId: row.publication_id,
          admittedAt: typeof saved.admittedAt === 'string' && Number.isFinite(Date.parse(saved.admittedAt))
            ? saved.admittedAt : (() => { throw new TypeError('invalid admitted time'); })(),
          priorLive: saved.priorLive && typeof saved.priorLive === 'object'
            ? { tableVersion: typeof saved.priorLive.tableVersion === 'string' ? saved.priorLive.tableVersion : null, publicationId: typeof saved.priorLive.publicationId === 'string' ? saved.priorLive.publicationId : null }
            : { tableVersion: null, publicationId: null },
        };
      }
      catch { return this.finishPublicationRefusal(row, actor, command, 'publication_evidence_invalid'); }
      const admission = intent.admission;
      if (admission.actor.clientId !== actor.clientId || admission.actor.userId !== actor.userId) {
        return this.finishPublicationRefusal(row, actor, command, 'request_conflict');
      }
      const existing = this.read();
      if (existing !== null && existing.clientId !== actor.clientId) {
        return this.finishPublicationRefusal(row, actor, command, 'conflict');
      }
      if ((existing?.snapshotId ?? null) !== command.expectedSnapshotId) {
        return this.finishPublicationRefusal(row, actor, command, 'conflict');
      }
      if (this.hasPendingTermination() || this.hasPendingLaunch()) {
        return this.finishPublicationRefusal(row, actor, command, 'end_run_coordination_unavailable');
      }
      const at = new Date().toISOString();
      const current = existing ?? initialPointer(actor.clientId, actor.userId, at);
      const publication = { publicationId: intent.publicationId, rawSourceSha256: admission.review.render.source.rawSourceSha256 };
      const dependencies: PointerOperationDependencies = {
        tables: [{ table: admission.table, renderedZoneTests: admission.renderedZoneTests }],
        runs: this.runs(),
        publishedTableVersions: this.publishedVersions(),
      };
      const pointerResult = command.action === 'publish'
        ? publish(current, admission.table.tableVersion, dependencies, this.controlWrite(actor.userId, at), publication)
        : rollback(current, admission.table.tableVersion, dependencies, this.controlWrite(actor.userId, at), publication);
      if (!pointerResult.ok) {
        const reason = pointerResult.reason === 'running_test_changed' ? pointerResult.reason : 'conflict';
        return this.finishPublicationRefusal(row, actor, command, reason);
      }
      this.writePointer(pointerResult.pointer);
      for (const run of pointerResult.zoneTestUpdates) this.writeRun(run);
      // Preserve the already-verified rendered arm proof beside the immutable
      // publication receipt. A later start never trusts caller-supplied hashes.
      this.ctx.storage.sql.exec(
        'INSERT OR REPLACE INTO published_zone_test_evidence (publication_id, rendered) VALUES (?, ?)',
        intent.publicationId, JSON.stringify(admission.renderedZoneTests),
      );
      this.ctx.storage.sql.exec('INSERT OR IGNORE INTO published_versions (table_version) VALUES (?)', admission.table.tableVersion);
      const receipt = PublicationReceiptSchema.parse({
        action: command.action,
        publicationId: intent.publicationId,
        requestId: command.requestId,
        review: admission.review,
        publisherUserId: admission.actor.userId,
        publisherSessionId: admission.actor.sessionId,
        fromPointer: existing,
        toPointer: pointerResult.pointer,
        requestResult: { outcome: 'applied' },
        appliedAt: at,
        targetPublicationId: command.action === 'rollback' ? command.publicationId : null,
      });
      this.ctx.storage.sql.exec('INSERT INTO publication_receipts (publication_id, receipt) VALUES (?, ?)', receipt.publicationId, JSON.stringify(receipt));
      const result: ControlResult = { ok: true, state: this.readControlState() };
      this.ctx.storage.sql.exec('UPDATE publication_operations SET result = ? WHERE user_id = ? AND request_id = ?', JSON.stringify(result), row.user_id, row.request_id);
      this.writeControlAudit(actor, command, 'applied', existing?.snapshotId ?? null, pointerResult.pointer.snapshotId, this.readHold('program'));
      return result;
    });
  }

  refusePublication(
    currentActor: OperatorControlContext,
    rawCommand: PublicationControlCommand,
    reason: Extract<ControlResult, { ok: false }>['reason'],
  ): Extract<ControlResult, { ok: false }> {
    const actor = OperatorControlContextSchema.parse(currentActor);
    const command = CoreControlCommandSchema.parse(rawCommand);
    if (command.action !== 'publish' && command.action !== 'rollback') throw new TypeError('publication command required');
    return this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql.exec<PublicationOperationRow>(
        'SELECT user_id, request_id, payload, intent, publication_id, result FROM publication_operations WHERE request_id = ?',
        command.requestId,
      ).toArray()[0];
      if (row === undefined || row.user_id !== actor.userId || row.payload !== JSON.stringify(command)) {
        return this.controlRefusal(actor, command, row === undefined ? 'verified_control_required' : 'request_conflict') as Extract<ControlResult, { ok: false }>;
      }
      if (row.result !== null) return JSON.parse(row.result) as Extract<ControlResult, { ok: false }>;
      return this.finishPublicationRefusal(row, actor, command, reason);
    });
  }

  private finishPublicationRefusal(
    row: PublicationOperationRow,
    actor: OperatorControlContext,
    command: PublicationControlCommand,
    reason: Extract<ControlResult, { ok: false }>['reason'],
  ): Extract<ControlResult, { ok: false }> {
    const result = this.controlRefusal(actor, command, reason) as Extract<ControlResult, { ok: false }>;
    this.ctx.storage.sql.exec('UPDATE publication_operations SET result = ? WHERE user_id = ? AND request_id = ?', JSON.stringify(result), row.user_id, row.request_id);
    return result;
  }

  setProgram(clientId: string, program: 'on' | 'off', actor: string): PointerOperationResult {
    return this.apply('setProgram', clientId, actor, { program }, [], (current, dependencies, write) => (
      setProgram(current, program, dependencies, write)
    ));
  }

  setZone(clientId: string, zoneId: string, state: 'off' | 'current', tables: StoredPointerTable[], actor: string): PointerOperationResult {
    return this.apply('setZone', clientId, actor, { zoneId, state }, tables, (current, dependencies, write) => (
      setZone(current, zoneId, state, dependencies, write)
    ));
  }

  stopZoneTest(clientId: string, runId: string, actor: string): PointerOperationResult {
    return this.apply('stopZoneTest', clientId, actor, { runId }, [], (current, dependencies, write) => (
      stopZoneTest(current, runId, dependencies, write)
    ));
  }

  launch(clientId: string, run: ProgramRun, actor: string): PointerOperationResult {
    return this.apply('launch', clientId, actor, { runId: run.runId, checkId: run.checkId }, [], (current, _dependencies, write) => launchProgram(current, run, write));
  }

  stop(clientId: string, runId: string, actor: string): PointerOperationResult {
    return this.apply('stop', clientId, actor, { runId }, [], (current, dependencies, write) => endProgram(current, runId, dependencies, write));
  }

  markRead(clientId: string, runId: string, actor: string): PointerOperationResult {
    return this.apply('markRead', clientId, actor, { runId }, [], (current, dependencies, write) => endProgram(current, runId, dependencies, write));
  }

  recordRefusal(clientId: string, action: OperatorAction, args: Record<string, string>, actor: string, outcome: OperatorRefusal): void {
    this.ctx.storage.transactionSync(() => {
      const at = new Date().toISOString();
      const existing = this.read();
      const current = existing ?? initialPointer(clientId, actor, at);
      if (existing === null) this.writePointer(current);
      this.writeAudit({
        clientId,
        at,
        actor,
        action,
        args,
        fromSnapshotId: existing?.snapshotId ?? null,
        toSnapshotId: null,
        outcome,
      });
    });
  }

  private apply(
    action: OperatorAction,
    clientId: string,
    actor: string,
    args: Record<string, string>,
    tables: StoredPointerTable[],
    operation: (current: Pointer, dependencies: PointerOperationDependencies, write: { snapshotId: string; updatedAt: string; updatedBy: string }) => PointerOperationResult,
  ): PointerOperationResult {
    return this.ctx.storage.transactionSync(() => {
      const emergencyOff = action === 'setProgram' && args.program === 'off';
      if (this.hasPendingTermination() && !emergencyOff) return { ok: false, reason: 'end_run_coordination_unavailable' };
      const at = new Date().toISOString();
      const existing = this.read();
      const current = existing ?? initialPointer(clientId, actor, at);
      const dependencies: PointerOperationDependencies = {
        tables,
        runs: this.runs(),
        publishedTableVersions: this.publishedVersions(),
      };
      const result = operation(current, dependencies, {
        snapshotId: crypto.randomUUID(),
        updatedAt: at,
        updatedBy: actor,
      });

      if (result.ok) {
        this.writePointer(result.pointer);
        for (const run of result.zoneTestUpdates) this.writeRun(run);
        if (action === 'publish') {
          this.ctx.storage.sql.exec('INSERT OR IGNORE INTO published_versions (table_version) VALUES (?)', args.tableVersion);
        }
      }
      this.writeAudit({
        clientId,
        at,
        actor,
        action,
        args,
        fromSnapshotId: existing?.snapshotId ?? null,
        toSnapshotId: result.ok ? result.pointer.snapshotId : null,
        outcome: result.ok ? 'applied' : result.reason,
      });
      return result;
    });
  }

  private applyControl(
    context: OperatorControlContext,
    command: CoreControlCommand,
    publishedTable: StoredPointerTable | null,
    runningRun: ProgramRun | null,
  ): ControlResult {
    const binding = JSON.stringify(context);
    const payload = JSON.stringify(command);
    // An admitted End already owns its request ID even before it has a result.
    // A safety-off with the same ID must not steal the eventual replay receipt.
    const reserved = this.ctx.storage.sql.exec<{ request_id: string }>(
      'SELECT request_id FROM end_run_operations WHERE request_id = ?', command.requestId,
    ).toArray()[0];
    if (reserved) return this.controlRefusal(context, command, 'request_conflict');
    if (this.hasReportRequest(command.requestId)) {
      return this.controlRefusal(context, command, 'request_conflict');
    }
    const prior = this.ctx.storage.sql.exec<RequestRow>(
      'SELECT binding, payload, result FROM control_requests WHERE request_id = ?',
      command.requestId,
    ).toArray()[0];
    if (prior !== undefined) {
      if (prior.binding === binding && prior.payload === payload) return JSON.parse(prior.result) as ControlResult;
      const refusal = this.controlRefusal(context, command, 'request_conflict');
      return refusal;
    }

    if ((this.hasPendingTermination() || this.hasPendingLaunch()) && command.action !== 'programOff' && command.action !== 'zoneOff') {
      return this.controlRefusal(context, command, 'end_run_coordination_unavailable');
    }

    const existing = this.read();
    // A normal service binding chooses this object by context.clientId. Keep
    // that boundary explicit here too: a manually obtained stub must not turn
    // a different store's pointer into a target.
    if (existing !== null && existing.clientId !== context.clientId) {
      return this.controlRefusal(context, command, 'conflict');
    }
    const at = new Date().toISOString();
    const current = existing ?? initialPointer(context.clientId, context.userId, at);
    const currentSnapshot = existing?.snapshotId ?? null;
    if (command.action !== 'programOff' && command.expectedSnapshotId !== currentSnapshot) {
      return this.storeControlResult(context, command, binding, payload, this.controlRefusal(context, command, 'conflict'));
    }
    if (publishedTable !== null && publishedTable.table.tableVersion !== current.tableVersion) {
      return this.storeControlResult(context, command, binding, payload, this.controlRefusal(context, command, 'conflict'));
    }
    if ('zoneId' in command && (publishedTable === null || !this.tableZones(publishedTable).has(command.zoneId))) {
      const reason = publishedTable === null ? 'unknown_table' : 'unknown_zone';
      return this.storeControlResult(context, command, binding, payload, this.controlRefusal(context, command, reason));
    }

    const legacyDefault: ControlHold = existing === null ? { state: 'clear' } : { state: 'unknown' };
    const scopeKey = 'zoneId' in command ? `zone:${command.zoneId}` : 'program';
    const hold = this.readHold(scopeKey) ?? legacyDefault;
    let pointerResult: PointerOperationResult | null = null;
    let nextHold = hold;
    let refusal: ControlResult | null = null;

    if (command.action === 'approveProgram' || command.action === 'approveZone') {
      if (context.role !== 'merchant') refusal = this.controlRefusal(context, command, 'merchant_role_required');
      else if (hold.state !== 'held'
        || command.approval.clientId !== context.clientId
        || command.approval.userId !== context.userId
        || command.approval.scope !== (command.action === 'approveProgram' ? 'program' : 'zone')
        || command.approval.zoneId !== ('zoneId' in command ? command.zoneId : null)
        || command.approval.offActionId !== command.offActionId
        || hold.offActionId !== command.offActionId) {
        refusal = this.controlRefusal(context, command, 'approval_mismatch');
      } else {
        nextHold = { state: 'held', offActionId: hold.offActionId, approval: { approvalId: command.approval.approvalId, userId: context.userId } };
        pointerResult = {
          ok: true,
          pointer: {
            ...current,
            generation: current.generation + 1,
            snapshotId: crypto.randomUUID(),
            updatedAt: at,
            updatedBy: context.userId,
          },
          zoneTestUpdates: [],
        };
      }
    } else if (command.action === 'stopZoneTest') {
      if (context.role === 'merchant') refusal = this.controlRefusal(context, command, 'operator_role_required');
      else {
        pointerResult = stopZoneTest(current, command.runId, {
          tables: [], runs: this.runs(), publishedTableVersions: this.publishedVersions(),
        }, this.controlWrite(context.userId, at));
      }
    } else if (command.action === 'endRun') {
      if (context.role !== 'principal') refusal = this.controlRefusal(context, command, 'principal_role_required');
      // `endProgram` can atomically update the pointer and zone-test records in
      // this object, but the durable program outcome is immutable R2 state.
      // Do not write either side until a coordinator can commit/recover both.
      else refusal = this.controlRefusal(context, command, 'end_run_coordination_unavailable');
    } else if (command.action === 'programOff' || command.action === 'zoneOff') {
      if (context.role === 'merchant') nextHold = { state: 'held', offActionId: crypto.randomUUID(), approval: null };
      pointerResult = 'zoneId' in command
        ? setZone(current, command.zoneId, 'off', { tables: publishedTable === null ? [] : [publishedTable], runs: this.runs(), publishedTableVersions: this.publishedVersions() }, this.controlWrite(context.userId, at))
        : setProgram(current, 'off', { tables: [], runs: this.runs(), publishedTableVersions: this.publishedVersions() }, this.controlWrite(context.userId, at));
    } else {
      if (hold.state === 'unknown' || (hold.state === 'held' && hold.approval === null)) {
        refusal = this.controlRefusal(context, command, 'merchant_approval_required');
      } else if (command.action === 'programOn' && (current.programRun === null || runningRun === null
        || runningRun.runId !== current.programRun.runId || runningRun.holdoutShare !== current.programRun.holdoutShare)) {
        refusal = this.controlRefusal(context, command, 'program_run_not_running');
      } else {
        pointerResult = 'zoneId' in command
          ? setZone(current, command.zoneId, 'current', { tables: publishedTable === null ? [] : [publishedTable], runs: this.runs(), publishedTableVersions: this.publishedVersions() }, this.controlWrite(context.userId, at))
          : setProgram(current, 'on', { tables: [], runs: this.runs(), publishedTableVersions: this.publishedVersions() }, this.controlWrite(context.userId, at));
      }
    }

    if (refusal !== null) return this.storeControlResult(context, command, binding, payload, refusal);
    if (pointerResult !== null && !pointerResult.ok) {
      const reason = pointerResult.reason === 'program_run_not_running'
        ? 'program_run_not_running'
        : pointerResult.reason === 'unknown_run'
          ? 'unknown_run'
          : 'conflict';
      return this.storeControlResult(context, command, binding, payload, this.controlRefusal(context, command, reason));
    }
    if (pointerResult?.ok) {
      this.writePointer(pointerResult.pointer);
      for (const run of pointerResult.zoneTestUpdates) this.writeRun(run);
    } else if (existing === null) this.writePointer(current);
    if (JSON.stringify(nextHold) !== JSON.stringify(hold) || this.readHold(scopeKey) === null) this.writeHold(scopeKey, nextHold);
    const result: ControlResult = { ok: true, state: this.readControlState() };
    this.writeControlAudit(context, command, 'applied', currentSnapshot, result.state.pointer?.snapshotId ?? null, nextHold);
    return this.storeControlResult(context, command, binding, payload, result, false);
  }

  private controlWrite(actor: string, at: string) {
    return { snapshotId: crypto.randomUUID(), updatedAt: at, updatedBy: actor };
  }

  protected async loadFinalCloseEvidenceForClaim(intent: EndRunIntent): Promise<FinalCloseEvidence> {
    const connection = (this.bindings as Cloudflare.Env & { PROGRAM_READ_HYPERDRIVE?: { connectionString: string } }).PROGRAM_READ_HYPERDRIVE?.connectionString;
    if (!connection || !intent.reportId || !intent.reviewId) throw new Error('final close reporter unavailable');
    const sql = postgres(connection, { max: 1, fetch_types: false, prepare: true, connect_timeout: 2 });
    try {
      return await reloadFinalCloseEvidence(sql, {
        clientId: intent.clientId, runId: intent.runId, reportId: intent.reportId,
        reviewId: intent.reviewId, principalUserId: intent.actor,
      });
    } finally { await sql.end({ timeout: 1 }); }
  }

  private async endRun(context: OperatorControlContext, command: TerminalCommand, recovering = false): Promise<ControlResult> {
    if (context.role !== 'principal') return this.controlRefusal(context, command, 'principal_role_required');
    const binding = JSON.stringify(context);
    const payload = JSON.stringify(command);
    const prior = this.ctx.storage.sql.exec<EndRunRow>(
      'SELECT request_id, binding, payload, intent, result FROM end_run_operations WHERE request_id = ?', command.requestId,
    ).toArray()[0];
    const samePrincipal = (savedBinding: string) => {
      const saved = OperatorControlContextSchema.parse(JSON.parse(savedBinding));
      return saved.clientId === context.clientId && saved.userId === context.userId && saved.role === 'principal';
    };
    const immutableRun = prior ? null : await readProgramRun(this.bindings, context.clientId, command.runId);
    let finalEvidence: Awaited<ReturnType<typeof assessFinalCloseEvidence>> | null = null;
    if (prior === undefined && command.action === 'finalClose' && immutableRun !== null) {
      finalEvidence = await assessFinalCloseEvidence({
        evidence: command.evidence,
        clientId: context.clientId,
        runId: command.runId,
        userId: context.userId,
        reportId: command.reportId,
        reviewId: command.reviewId,
        run: immutableRun,
        now: new Date().toISOString(),
      });
      if (!finalEvidence.eligible) return this.controlRefusal(context, command, finalEvidence.reason);
    }
    // Schedule recovery before admitting the intent so a crash cannot leave a
    // persisted operation without a wakeup. Refused requests leave one harmless alarm.
    if (!recovering && await this.ctx.storage.getAlarm() === null) await this.ctx.storage.setAlarm(Date.now() + 30_000);

    const admitted = this.ctx.storage.transactionSync(() => {
      const completed = this.ctx.storage.sql.exec<RequestRow>(
        'SELECT binding, payload, result FROM control_requests WHERE request_id = ?', command.requestId,
      ).toArray()[0];
      if (completed !== undefined) {
        return samePrincipal(completed.binding) && completed.payload === payload
          ? { kind: 'result' as const, result: JSON.parse(completed.result) as ControlResult }
          : { kind: 'result' as const, result: this.controlRefusal(context, command, 'request_conflict') };
      }

      const operation = this.ctx.storage.sql.exec<EndRunRow>(
        'SELECT request_id, binding, payload, intent, result FROM end_run_operations WHERE request_id = ?', command.requestId,
      ).toArray()[0];
      if (operation !== undefined) {
        if (!samePrincipal(operation.binding) || operation.payload !== payload) {
          return { kind: 'result' as const, result: this.controlRefusal(context, command, 'request_conflict') };
        }
        return { kind: 'intent' as const, intent: JSON.parse(operation.intent) as EndRunIntent };
      }

      if (this.hasReportRequest(command.requestId)) {
        return { kind: 'result' as const, result: this.controlRefusal(context, command, 'request_conflict') };
      }

      const current = this.read();
      if (context.role !== 'principal') return { kind: 'result' as const, result: this.controlRefusal(context, command, 'principal_role_required') };
      const activeRun = current?.programRun;
      if (current === null || current.clientId !== context.clientId
        || current.snapshotId !== command.expectedSnapshotId
        || activeRun?.runId !== command.runId
        || immutableRun === null || immutableRun.runId !== command.runId
        || immutableRun.clientId !== context.clientId
        || immutableRun.holdoutShare !== activeRun?.holdoutShare) {
        const reason = activeRun?.runId !== command.runId || immutableRun === null ? 'program_run_not_running' : 'conflict';
        return { kind: 'result' as const, result: this.controlRefusal(context, command, reason) };
      }
      if (this.hasPendingTermination() || this.hasPendingLaunch() || this.hasUnresolvedProgramReport(command.runId)) {
        return { kind: 'result' as const, result: this.controlRefusal(context, command, 'request_conflict') };
      }

      const intent: EndRunIntent = {
        clientId: context.clientId,
        runId: command.runId,
        requestId: command.requestId,
        expectedSnapshotId: command.expectedSnapshotId,
        actor: context.userId,
        sessionId: context.sessionId,
        endedAt: new Date().toISOString(),
        terminalStatus: command.action === 'finalClose' ? 'read' : 'aborted',
        ...(command.action === 'finalClose' && finalEvidence?.eligible ? {
          reviewId: finalEvidence.review.review_id,
          reportId: finalEvidence.review.report_id,
          reportDigest: finalEvidence.review.report_digest,
        } : {}),
      };
      this.ctx.storage.sql.exec(
        'INSERT INTO end_run_operations (request_id, binding, payload, intent, result) VALUES (?, ?, ?, ?, NULL)',
        command.requestId, binding, payload, JSON.stringify(intent),
      );
      return { kind: 'intent' as const, intent };
    });

    if (admitted.kind === 'result') return admitted.result;
    if (admitted.intent.terminalStatus === 'read' && !admitted.intent.evidenceVerified) {
      // The durable claim above excludes every unfinished or new report. Read SQL
      // only now: Console's earlier inventory can predate a completed report.
      let assessment: Awaited<ReturnType<typeof assessFinalCloseEvidence>>;
      try {
        const fresh = await this.loadFinalCloseEvidenceForClaim(admitted.intent);
        const run = immutableRun ?? await readProgramRun(this.bindings, admitted.intent.clientId, admitted.intent.runId);
        if (run === null) return this.controlRefusal(context, command, 'end_run_coordination_unavailable');
        assessment = await assessFinalCloseEvidence({
          evidence: fresh, clientId: admitted.intent.clientId, runId: admitted.intent.runId,
          userId: admitted.intent.actor, reportId: admitted.intent.reportId!, reviewId: admitted.intent.reviewId!,
          run, now: new Date().toISOString(),
        });
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
        if (!['42501', '40001', '54000', '22023'].includes(String(code))) {
          return this.controlRefusal(context, command, 'end_run_coordination_unavailable');
        }
        assessment = { eligible: false, reason: 'final_report_evidence_invalid' };
      }
      const verified = this.ctx.storage.transactionSync(() => {
        const row = this.ctx.storage.sql.exec<EndRunRow>(
          'SELECT request_id, binding, payload, intent, result FROM end_run_operations WHERE request_id = ?', command.requestId,
        ).one();
        if (row.result !== null) return JSON.parse(row.result) as ControlResult;
        const intent = JSON.parse(row.intent) as EndRunIntent;
        if (intent.evidenceVerified) return null;
        if (!assessment.eligible) {
          const original = OperatorControlContextSchema.parse(JSON.parse(row.binding));
          const result = this.controlRefusal(original, command, assessment.reason);
          this.storeControlResult(original, command, row.binding, row.payload, result, false);
          this.ctx.storage.sql.exec('UPDATE end_run_operations SET result = ? WHERE request_id = ?', JSON.stringify(result), command.requestId);
          return result;
        }
        intent.evidenceVerified = true;
        this.ctx.storage.sql.exec('UPDATE end_run_operations SET intent = ? WHERE request_id = ?', JSON.stringify(intent), command.requestId);
        return null;
      });
      if (verified !== null) return verified;
    }
    const reconciled = await reconcileRunTerminal(this.bindings, admitted.intent.clientId, admitted.intent.runId, {
      status: admitted.intent.terminalStatus, endedAt: admitted.intent.endedAt, actor: admitted.intent.actor,
    });
    if (!reconciled.ok) return this.controlRefusal(context, command, 'end_run_coordination_unavailable');

    const completedResult = this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql.exec<EndRunRow>(
        'SELECT request_id, binding, payload, intent, result FROM end_run_operations WHERE request_id = ?', command.requestId,
      ).one();
      if (row.result !== null) return JSON.parse(row.result) as ControlResult;
      const current = this.read();
      if (current === null || current.clientId !== admitted.intent.clientId || current.programRun?.runId !== admitted.intent.runId) {
        return this.controlRefusal(context, command, 'end_run_coordination_unavailable');
      }
      const ended = endProgram(current, admitted.intent.runId, {
        tables: [], runs: this.runs(), publishedTableVersions: this.publishedVersions(),
      }, this.controlWrite(admitted.intent.actor, new Date().toISOString()));
      if (!ended.ok) return this.controlRefusal(context, command, 'end_run_coordination_unavailable');
      this.writePointer(ended.pointer);
      for (const run of ended.zoneTestUpdates) this.writeRun(run);
      const result: ControlResult = { ok: true, state: this.readControlState() };
      const originalContext = OperatorControlContextSchema.parse(JSON.parse(row.binding));
      this.writeControlAudit(originalContext, command, 'applied', current.snapshotId, ended.pointer.snapshotId, this.readHold('program'));
      this.ctx.storage.sql.exec(
        'INSERT INTO control_requests (request_id, binding, payload, result) VALUES (?, ?, ?, ?)',
        command.requestId, row.binding, payload, JSON.stringify(result),
      );
      this.ctx.storage.sql.exec('UPDATE end_run_operations SET result = ? WHERE request_id = ?', JSON.stringify(result), command.requestId);
      return result;
    });
    if (!this.hasPendingTermination()) await this.ctx.storage.deleteAlarm();
    return completedResult;
  }

  private sameLaunchUser(savedBinding: string, context: OperatorControlContext): boolean {
    try {
      const saved = OperatorControlContextSchema.parse(JSON.parse(savedBinding));
      // Session rotation is expected on a retry; the original session remains
      // audit evidence but does not grant a different user replay rights.
      return saved.clientId === context.clientId && saved.userId === context.userId && saved.role === 'principal' && context.role === 'principal';
    } catch { return false; }
  }

  private launchIntent(row: LaunchOperationRow): LaunchIntent | null {
    if (row.intent === null) return null;
    try {
      const value = JSON.parse(row.intent) as LaunchIntent;
      return value.clientId && value.requestId && value.request && value.actor && value.sessionId && value.savedAt && value.snapshotId && value.tableVersion ? value : null;
    } catch { return null; }
  }

  private replayLaunch(
    context: OperatorControlContext,
    request: ProgramLaunchEvidenceRequest,
    row: LaunchOperationRow,
    _binding: string,
    payload: string,
  ): LaunchReservation {
    if (!this.sameLaunchUser(row.binding, context) || row.payload !== payload) {
      return { ok: false, reason: 'request_conflict' };
    }
    if (row.result !== null) return JSON.parse(row.result) as ProgramLaunchActionResult;
    const intent = this.launchIntent(row);
    if (intent?.run !== undefined && intent.receipt !== undefined) return { ok: true, state: 'frozen', run: intent.run, receipt: intent.receipt };
    return { ok: true, state: 'reserved' };
  }

  private launchRefusal(
    context: OperatorControlContext,
    request: ProgramLaunchEvidenceRequest,
    reason: Extract<ProgramLaunchActionResult, { ok: false }>['reason'],
    row?: LaunchOperationRow,
  ): ProgramLaunchActionResult {
    const result: ProgramLaunchActionResult = { ok: false, reason };
    if (row !== undefined) {
      if (row.result !== null) return JSON.parse(row.result) as ProgramLaunchActionResult;
      this.ctx.storage.sql.exec('UPDATE launch_operations SET result = ? WHERE request_id = ?', JSON.stringify(result), request.requestId);
    } else {
      this.ctx.storage.sql.exec(
        'INSERT INTO launch_operations (request_id, binding, payload, intent, result) VALUES (?, ?, ?, NULL, ?)',
        request.requestId, JSON.stringify(context), JSON.stringify(request), JSON.stringify(result),
      );
    }
    const state = this.readControlState();
    this.writeAudit({
      clientId: context.clientId, at: new Date().toISOString(), actor: context.userId, action: 'launch',
      args: { requestId: request.requestId, runId: request.runId, checkId: request.expectedCheckId, sessionId: context.sessionId },
      fromSnapshotId: state.pointer?.snapshotId ?? null, toSnapshotId: null, outcome: reason as OperatorAuditRow['outcome'],
    });
    return result;
  }

  private readHold(scopeKey: string): ControlHold | null {
    const row = this.ctx.storage.sql.exec<HoldRow>('SELECT scope_key, hold FROM control_holds WHERE scope_key = ?', scopeKey).toArray()[0];
    return row === undefined ? null : this.parseHold(row.hold);
  }

  private parseHold(serialized: string): ControlHold {
    try {
      const parsed = ControlHoldSchema.safeParse(JSON.parse(serialized));
      return parsed.success ? parsed.data : { state: 'unknown' };
    } catch {
      return { state: 'unknown' };
    }
  }

  private writeHold(scopeKey: string, hold: ControlHold): void {
    this.ctx.storage.sql.exec(
      'INSERT INTO control_holds (scope_key, hold) VALUES (?, ?) ON CONFLICT (scope_key) DO UPDATE SET hold = excluded.hold',
      scopeKey,
      JSON.stringify(hold),
    );
  }

  private storeControlResult(
    context: OperatorControlContext,
    command: CoreControlCommand,
    binding: string,
    payload: string,
    result: ControlResult,
    audit = true,
  ): ControlResult {
    this.ctx.storage.sql.exec(
      'INSERT INTO control_requests (request_id, binding, payload, result) VALUES (?, ?, ?, ?)',
      command.requestId,
      binding,
      payload,
      JSON.stringify(result),
    );
    if (audit && result.ok) this.writeControlAudit(context, command, 'applied', result.state.pointer?.snapshotId ?? null, null, null);
    return result;
  }

  private controlRefusal(context: OperatorControlContext, command: CoreControlCommand, reason: Extract<ControlResult, { ok: false }>['reason']): ControlResult {
    const state = this.readControlState();
    // A refusal is durable activity too. Exact replayed results return before
    // reaching this helper; a new failed attempt retains its own observation.
    this.writeControlAudit(context, command, reason, state.pointer?.snapshotId ?? null, null,
      this.readHold('zoneId' in command ? `zone:${command.zoneId}` : 'program'));
    return { ok: false, reason, state };
  }

  private writeControlAudit(
    context: OperatorControlContext,
    command: CoreControlCommand,
    outcome: OperatorAuditRow['outcome'],
    fromSnapshotId: string | null,
    toSnapshotId: string | null,
    hold: ControlHold | null,
  ): void {
    const approval = 'approval' in command ? command.approval : null;
    this.writeAudit({
      clientId: context.clientId,
      at: new Date().toISOString(),
      actor: context.userId,
      action: command.action,
      args: {
        requestId: command.requestId,
        role: context.role,
        ...(command.action === 'programOff' ? { program: 'off' } : command.action === 'programOn' ? { program: 'on' } : {}),
        ...(command.action === 'zoneOff' ? { state: 'off' } : command.action === 'zoneCurrent' ? { state: 'current' } : {}),
        sessionId: context.sessionId,
        expectedSnapshotId: command.expectedSnapshotId ?? '',
        ...('zoneId' in command ? { zoneId: command.zoneId } : {}),
        ...('runId' in command ? { runId: command.runId } : {}),
        ...(command.action === 'finalClose' ? {
          reviewId: command.evidence.review.review_id,
          reportId: command.evidence.review.report_id,
          reportDigest: command.evidence.review.report_digest,
        } : {}),
        ...(hold?.state === 'held' ? { offActionId: hold.offActionId } : {}),
        ...(approval ? { approvalId: approval.approvalId } : {}),
      },
      fromSnapshotId,
      toSnapshotId,
      outcome,
    });
  }

  private async publishedTable(clientId: string, requireArmEvidence = true): Promise<{ table: StoredPointerTable | null; reason: 'missing' | 'unavailable' | 'invalid' | null }> {
    const pointer = this.read();
    if (pointer?.tableVersion === null || pointer === null) return { table: null, reason: 'missing' };
    const key = `clients/${clientId}/tables/${pointer.tableVersion}.json`;
    if (pointer.publication !== undefined && pointer.publication !== null) {
      const exact = await readExactPublishedTable(this.bindings.EDGE_R2, this.bindings.EDGE_KV, {
        clientId,
        tableVersion: pointer.tableVersion,
        rawSourceSha256: pointer.publication.rawSourceSha256,
      });
      if (!exact.ok) return { table: null, reason: exact.reason };
      // Ordinary section controls need the exact published table, not test-arm admission.
      if (!requireArmEvidence) return { table: {table:exact.table,renderedZoneTests:[]}, reason: null };
      try {
        const rendered = this.readPublishedZoneTestEvidence(pointer.publication.publicationId);
        return !rendered.ok ? { table: null, reason: rendered.reason } : { table: { table: exact.table, renderedZoneTests: rendered.evidence }, reason: null };
      } catch { return { table: null, reason: 'invalid' }; }
    }
    // Explicit legacy path for pointers written before publication identities.
    const fromKv = await this.bindings.EDGE_KV.get(key);
    const serialized = fromKv ?? await (async () => {
      const object = await this.bindings.EDGE_R2.get(key);
      return object === null ? null : object.text();
    })();
    if (serialized === null) return { table: null, reason: 'missing' };
    let parsed;
    try { parsed = LayoutTableSchema.safeParse(JSON.parse(serialized)); }
    catch { return { table: null, reason: 'invalid' }; }
    if (!parsed.success || parsed.data.clientId !== clientId || parsed.data.tableVersion !== pointer.tableVersion) return { table: null, reason: 'invalid' };
    return { table: { table: parsed.data, renderedZoneTests: [] }, reason: null };
  }

  private tableZones(table: StoredPointerTable): Set<string> {
    const zones = new Set<string>();
    for (const [pageType, states] of Object.entries(table.table.rows)) {
      for (const row of Object.values(states)) for (const zoneId of Object.keys(row.zones)) zones.add(`${pageType}.${zoneId}`);
    }
    return zones;
  }

  private writePointer(pointer: Pointer): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO pointer (singleton, pointer)
       VALUES (1, ?)
       ON CONFLICT (singleton) DO UPDATE SET pointer = excluded.pointer`,
      JSON.stringify(PointerSchema.parse(pointer)),
    );
  }

  private writeAudit(row: Omit<OperatorAuditRow, 'seq'>): void {
    this.ctx.storage.sql.exec('INSERT INTO operator_audit (row) VALUES (?)', JSON.stringify(row));
  }

  private runs(): ZoneTestRun[] {
    return this.ctx.storage.sql.exec<JsonRow>('SELECT run FROM zone_test_runs').toArray()
      .map((row) => ZoneTestRunSchema.parse(JSON.parse(String(row.run))));
  }

  private zoneTestReadFailure(reason: Extract<ZoneTestRunReadResult, { ok: false }>['reason']): ZoneTestRunReadResult {
    return ZoneTestRunReadResultSchema.parse({ ok: false, reason });
  }

  private zoneTestReadResultFits(result: ZoneTestRunReadResult): boolean {
    try {
      return new TextEncoder().encode(JSON.stringify(ZoneTestRunReadResultSchema.parse(result))).byteLength <= ZONE_TEST_RUN_READ_MAX_BYTES;
    } catch {
      return false;
    }
  }

  private writeRun(run: ZoneTestRun): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO zone_test_runs (run_id, run) VALUES (?, ?)
       ON CONFLICT (run_id) DO UPDATE SET run = excluded.run`,
      run.runId,
      JSON.stringify(ZoneTestRunSchema.parse(run)),
    );
  }

  private publishedVersions(): string[] {
    return this.ctx.storage.sql.exec<JsonRow>('SELECT table_version FROM published_versions').toArray()
      .map((row) => String(row.table_version));
  }
}
