import { DurableObject } from 'cloudflare:workers';

type EarliestExpiryRow = Record<string, number | null> & {
  expires_at: number | null;
};

export class ReplayGuardObject extends DurableObject {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS replay_requests (
        request_id TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE INDEX IF NOT EXISTS replay_requests_by_expiry
      ON replay_requests (expires_at)
    `);
    this.ctx.waitUntil(this.scheduleNextAlarm());
  }

  async claim(requestId: string, expiresAt: number): Promise<boolean> {
    const now = Date.now();
    this.deleteExpired(now);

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
    await this.scheduleNextAlarm();
    return true;
  }

  override async alarm(): Promise<void> {
    this.deleteExpired(Date.now());
    await this.scheduleNextAlarm();
  }

  private deleteExpired(now: number): void {
    this.ctx.storage.sql.exec(
      'DELETE FROM replay_requests WHERE expires_at <= ?',
      now,
    );
  }

  private async scheduleNextAlarm(): Promise<void> {
    const { expires_at: earliestExpiry } = this.ctx.storage.sql.exec<EarliestExpiryRow>(
      'SELECT MIN(expires_at) AS expires_at FROM replay_requests',
    ).one();
    const currentAlarm = await this.ctx.storage.getAlarm();

    if (earliestExpiry === null) {
      if (currentAlarm !== null) await this.ctx.storage.deleteAlarm();
      return;
    }
    if (currentAlarm !== earliestExpiry) {
      await this.ctx.storage.setAlarm(earliestExpiry);
    }
  }
}
