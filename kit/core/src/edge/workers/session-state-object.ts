import { DurableObject } from 'cloudflare:workers';

import type {
  ReclassificationInput,
  ClaimedSessionRead,
  ClaimedSessionSnapshot,
  StoredClassificationFailure,
  StoredSessionOutcome,
  StoredSessionResult,
  StoredSessionSnapshot,
} from '../session-state.js';
import { sessionBands, type PageFact } from '../../signals/in-session.js';
import type { Traffic } from '../../contracts/events.js';

export const RECLASSIFY_MIN_NEW_FACTS = 2;

type SessionStateRow = Record<string, string | null> & {
  result: string | null;
};

type SessionContextRow = Record<string, string | number | null> & {
  current_result: string | null;
  landing_signals: string | null;
  page_facts: string | null;
  page_fact_count: number | null;
  last_bands: string | null;
  last_reclassification_fact_count: number | null;
  reclassification_count: number | null;
  group_name: string | null;
  traffic: string | null;
};

export class SessionStateObject extends DurableObject {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS session_state (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        claimed_at INTEGER NOT NULL,
        result TEXT
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS session_context (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        current_result TEXT,
        landing_signals TEXT,
        page_facts TEXT,
        page_fact_count INTEGER NOT NULL DEFAULT 0,
        last_bands TEXT,
        last_reclassification_fact_count INTEGER NOT NULL DEFAULT 0,
        reclassification_count INTEGER NOT NULL DEFAULT 0,
        group_name TEXT,
        traffic TEXT
      )
    `);
    this.ensureSessionContextColumn('page_fact_count', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureSessionContextColumn('last_reclassification_fact_count', 'INTEGER NOT NULL DEFAULT 0');
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS reclassification_claims (
        claim_token TEXT PRIMARY KEY
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS replay_requests (
        request_id TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      )
    `);
  }

  private ensureSessionContextColumn(name: string, definition: string): void {
    const columns = this.ctx.storage.sql.exec<{ name: string }>('PRAGMA table_info(session_context)').toArray();
    if (!columns.some((column) => column.name === name)) {
      this.ctx.storage.sql.exec(`ALTER TABLE session_context ADD COLUMN ${name} ${definition}`);
    }
  }

  claimLanding(): boolean {
    const inserted = this.ctx.storage.sql.exec(
      'INSERT OR IGNORE INTO session_state (singleton, claimed_at) VALUES (1, ?)',
      Date.now(),
    );
    return inserted.rowsWritten === 1;
  }

  store(result: StoredSessionResult, context?: {
    landingSignals: { id: string; value: string }[];
    group: 'kit' | 'control';
    traffic: Traffic;
  }): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO session_state (singleton, claimed_at, result)
       VALUES (1, ?, ?)
       ON CONFLICT (singleton) DO UPDATE SET result = excluded.result`,
      Date.now(),
      JSON.stringify(result),
    );
    this.ctx.storage.sql.exec(
      `INSERT INTO session_context (singleton, current_result, landing_signals, page_facts, last_bands, reclassification_count, group_name, traffic)
       VALUES (1, ?, ?, '[]', '[]', 0, ?, ?)
       ON CONFLICT (singleton) DO UPDATE SET
         current_result = excluded.current_result,
         landing_signals = excluded.landing_signals,
         group_name = COALESCE(session_context.group_name, excluded.group_name),
         traffic = COALESCE(session_context.traffic, excluded.traffic)`,
      JSON.stringify(result),
      JSON.stringify(context?.landingSignals ?? []),
      context?.group ?? null,
      context?.traffic ?? null,
    );
  }

  storeFailed(failedAt: number): void {
    const failure: StoredClassificationFailure = { classificationFailed: true, failedAt };
    this.ctx.storage.sql.exec(
      `INSERT INTO session_state (singleton, claimed_at, result)
       VALUES (1, ?, ?)
       ON CONFLICT (singleton) DO UPDATE SET result = excluded.result
       WHERE session_state.result IS NULL`,
      failedAt,
      JSON.stringify(failure),
    );
    this.ctx.storage.sql.exec(
      `INSERT INTO session_context (singleton, current_result, landing_signals, page_facts, last_bands, reclassification_count)
       VALUES (1, ?, '[]', '[]', '[]', 0)
       ON CONFLICT (singleton) DO UPDATE SET current_result = excluded.current_result
       WHERE session_context.current_result IS NULL`,
      JSON.stringify(failure),
    );
  }

  read(): StoredSessionOutcome | null {
    return this.readSnapshot().current;
  }

  claimAndRead(requestId: string, expiresAt: number): ClaimedSessionRead {
    if (!this.claimReplayRequest(requestId, expiresAt)) return { replayed: true };
    return { replayed: false, result: this.read() };
  }

  claimAndReadSnapshot(requestId: string, expiresAt: number): ClaimedSessionSnapshot {
    if (!this.claimReplayRequest(requestId, expiresAt)) return { replayed: true };
    return { replayed: false, snapshot: this.readSnapshot() };
  }

  readSnapshot(): StoredSessionSnapshot {
    const row = this.ctx.storage.sql.exec<SessionStateRow>(
      'SELECT result FROM session_state WHERE singleton = 1',
    ).toArray()[0];
    const context = this.ctx.storage.sql.exec<SessionContextRow>(
      'SELECT current_result, landing_signals, page_facts, page_fact_count, last_bands, last_reclassification_fact_count, reclassification_count, group_name, traffic FROM session_context WHERE singleton = 1',
    ).toArray()[0];
    const landing = row?.result ? JSON.parse(row.result) as StoredSessionOutcome : null;
    return {
      landing,
      current: context?.current_result ? JSON.parse(context.current_result) as StoredSessionOutcome : landing,
      landingSignals: context?.landing_signals ? JSON.parse(context.landing_signals) as { id: string; value: string }[] : [],
      facts: context?.page_facts ? JSON.parse(context.page_facts) as PageFact[] : [],
      factCount: Number(context?.page_fact_count ?? 0),
      lastBands: context?.last_bands ? JSON.parse(context.last_bands) as { id: string; value: string }[] : [],
      lastReclassificationFactCount: Number(context?.last_reclassification_fact_count ?? 0),
      reclassificationCount: Number(context?.reclassification_count ?? 0),
      group: context?.group_name === 'kit' || context?.group_name === 'control' ? context.group_name : null,
      traffic: context?.traffic === 'shopper' || context?.traffic === 'synthetic' || context?.traffic === 'simulated' ? context.traffic : null,
    };
  }

  appendFact(fact: PageFact): StoredSessionSnapshot {
    const snapshot = this.readSnapshot();
    const facts = [...snapshot.facts, fact].slice(-50);
    this.ctx.storage.sql.exec(
      `INSERT INTO session_context (singleton, page_facts, page_fact_count, last_bands, reclassification_count)
       VALUES (1, ?, 1, '[]', 0)
       ON CONFLICT (singleton) DO UPDATE SET
         page_facts = excluded.page_facts,
         page_fact_count = session_context.page_fact_count + 1`,
      JSON.stringify(facts),
    );
    return { ...this.readSnapshot(), facts };
  }

  beginReclassification(bands: { id: string; value: string }[]): ReclassificationInput | null {
    const snapshot = this.readSnapshot();
    if (!snapshot.landing || !snapshot.current || 'classificationFailed' in snapshot.landing || 'classificationFailed' in snapshot.current
      || snapshot.group === null || snapshot.traffic === null || snapshot.reclassificationCount >= 3
      || JSON.stringify(snapshot.lastBands) === JSON.stringify(bands)
      || snapshot.factCount - snapshot.lastReclassificationFactCount < RECLASSIFY_MIN_NEW_FACTS) return null;
    const claimToken = crypto.randomUUID();
    // These synchronous Durable Object storage calls have no await between them, so the reservation is one atomic step.
    const reserved = this.ctx.storage.sql.exec(
      `UPDATE session_context
       SET reclassification_count = reclassification_count + 1,
           last_bands = ?,
           last_reclassification_fact_count = ?
       WHERE singleton = 1 AND reclassification_count < 3`,
      JSON.stringify(bands),
      snapshot.factCount,
    );
    if (reserved.rowsWritten !== 1) return null;
    this.ctx.storage.sql.exec(
      'INSERT INTO reclassification_claims (claim_token) VALUES (?)',
      claimToken,
    );
    // A failed or refused model call keeps this slot: it spent, or tried to spend, a provider call.
    return { claimToken, landingSignals: snapshot.landingSignals, current: snapshot.current, group: snapshot.group, traffic: snapshot.traffic };
  }

  completeReclassification(result: StoredSessionResult, claimToken: string): void {
    this.ctx.storage.sql.exec(
      `UPDATE session_context SET current_result = ?
       WHERE singleton = 1
         AND EXISTS (SELECT 1 FROM reclassification_claims WHERE claim_token = ?)`,
      JSON.stringify(result),
      claimToken,
    );
  }

  private claimReplayRequest(requestId: string, expiresAt: number): boolean {
    const now = Date.now();
    this.ctx.storage.sql.exec('DELETE FROM replay_requests WHERE expires_at <= ?', now);
    const existing = this.ctx.storage.sql.exec<{ expires_at: number }>(
      'SELECT expires_at FROM replay_requests WHERE request_id = ?',
      requestId,
    ).toArray()[0];
    if (existing !== undefined && existing.expires_at > now) return false;
    this.ctx.storage.sql.exec(
      `INSERT INTO replay_requests (request_id, expires_at)
       VALUES (?, ?)
       ON CONFLICT (request_id) DO UPDATE SET expires_at = excluded.expires_at`,
      requestId,
      expiresAt,
    );
    return true;
  }
}
