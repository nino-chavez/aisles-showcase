import { DurableObject } from 'cloudflare:workers';

export interface SpendToday {
  day: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
}

type SpendRow = Record<string, string | number> & {
  calls: number;
  input_tokens: number;
  output_tokens: number;
};

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** A per-client, daily model-call counter. All mutations are synchronous SQLite operations. */
export class SpendCounterObject extends DurableObject {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS daily_spend (
        day TEXT PRIMARY KEY,
        calls INTEGER NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0
      )
    `);
  }

  reserve(units: number, cap: number | null, now = Date.now()): boolean {
    if (!Number.isSafeInteger(units) || units < 1) throw new TypeError('units must be a positive integer');
    if (cap !== null && (!Number.isSafeInteger(cap) || cap < 1)) throw new TypeError('cap must be a positive integer or null');

    const day = utcDay(now);
    this.ctx.storage.sql.exec(
      'INSERT INTO daily_spend (day, calls) VALUES (?, 0) ON CONFLICT (day) DO NOTHING',
      day,
    );
    const current = this.ctx.storage.sql.exec<SpendRow>(
      'SELECT calls, input_tokens, output_tokens FROM daily_spend WHERE day = ?',
      day,
    ).one();
    if (cap !== null && current.calls + units > cap) return false;

    this.ctx.storage.sql.exec('UPDATE daily_spend SET calls = calls + ? WHERE day = ?', units, day);
    return true;
  }

  recordUsage(inputTokens: number, outputTokens: number, now = Date.now()): void {
    if (!Number.isSafeInteger(inputTokens) || inputTokens < 0) throw new TypeError('inputTokens must be a nonnegative integer');
    if (!Number.isSafeInteger(outputTokens) || outputTokens < 0) throw new TypeError('outputTokens must be a nonnegative integer');

    const day = utcDay(now);
    this.ctx.storage.sql.exec(
      'INSERT INTO daily_spend (day, calls) VALUES (?, 0) ON CONFLICT (day) DO NOTHING',
      day,
    );
    this.ctx.storage.sql.exec(
      'UPDATE daily_spend SET input_tokens = input_tokens + ?, output_tokens = output_tokens + ? WHERE day = ?',
      inputTokens,
      outputTokens,
      day,
    );
  }

  today(now = Date.now()): SpendToday {
    const day = utcDay(now);
    const current = this.ctx.storage.sql.exec<SpendRow>(
      'SELECT calls, input_tokens, output_tokens FROM daily_spend WHERE day = ?',
      day,
    ).toArray()[0];
    return {
      day,
      calls: current?.calls ?? 0,
      inputTokens: current?.input_tokens ?? 0,
      outputTokens: current?.output_tokens ?? 0,
    };
  }
}
