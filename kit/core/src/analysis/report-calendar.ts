/**
 * Frozen store-local reporting calendar. `Intl` is available in both the
 * configured Workers runtime and Node test project, so calendar resolution
 * does not need a second timezone database or a browser-provided offset.
 */
export const REPORT_CALENDAR_RULE_VERSION = 1 as const;

export type ReportCalendar = {
  ruleVersion: typeof REPORT_CALENDAR_RULE_VERSION;
  timeZone: string;
  monthlyCutoffs: string[];
};

type LocalParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

function formatter(timeZone: string): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat('en-CA-u-ca-gregory-nu-latn', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
  } catch {
    throw new TypeError('store timeZone must be a valid named IANA timezone');
  }
}

export function isNamedIanaTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 1 || (value !== 'UTC' && !value.includes('/'))) return false;
  try { formatter(value); return true; } catch { return false; }
}

function parts(format: Intl.DateTimeFormat, at: number): LocalParts {
  const values = Object.fromEntries(format.formatToParts(new Date(at))
    .filter((part) => part.type !== 'literal').map((part) => [part.type, Number(part.value)]));
  return { year: values.year!, month: values.month!, day: values.day!, hour: values.hour!, minute: values.minute!, second: values.second! };
}

function compare(left: LocalParts, right: LocalParts): number {
  for (const key of ['year', 'month', 'day', 'hour', 'minute', 'second'] as const) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
  }
  return 0;
}

/** First real instant of a local civil month, including a midnight DST jump. */
function monthStartInstant(format: Intl.DateTimeFormat, year: number, month: number): number {
  const wanted: LocalParts = { year, month, day: 1, hour: 0, minute: 0, second: 0 };
  // IANA offsets fit inside this interval. The comparison stays in local civil
  // time, so a repeated or skipped UTC offset cannot change the chosen instant.
  let low = Date.UTC(year, month - 1, 1) - 26 * 60 * 60 * 1_000;
  let high = Date.UTC(year, month - 1, 1) + 26 * 60 * 60 * 1_000;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (compare(parts(format, middle), wanted) < 0) low = middle + 1;
    else high = middle;
  }
  const second = Math.ceil(low / 1_000) * 1_000;
  if (compare(parts(format, second), wanted) < 0) throw new TypeError('unable to resolve store-local month boundary');
  return second;
}

/**
 * Materialize only boundaries strictly inside the immutable run interval.
 * The returned instants are the durable schedule; later timezone-rule changes
 * do not reinterpret an already-launched run.
 */
export function storeLocalMonthlyCutoffs(startedAtInput: string, horizonInput: string, timeZone: string): string[] {
  if (!isNamedIanaTimeZone(timeZone)) throw new TypeError('store timeZone must be a valid named IANA timezone');
  const startedAt = Date.parse(startedAtInput), horizon = Date.parse(horizonInput);
  if (!Number.isFinite(startedAt) || !Number.isFinite(horizon) || horizon <= startedAt) throw new TypeError('calendar interval is invalid');
  const format = formatter(timeZone);
  const start = parts(format, startedAt);
  let year = start.year, month = start.month + 1;
  if (month === 13) { year++; month = 1; }
  const output: string[] = [];
  for (;;) {
    const instant = monthStartInstant(format, year, month);
    if (instant >= horizon) return output;
    if (instant > startedAt) output.push(new Date(instant).toISOString());
    month++;
    if (month === 13) { year++; month = 1; }
  }
}

export function buildReportCalendar(startedAt: string, horizon: string, timeZone: string): ReportCalendar {
  return { ruleVersion: REPORT_CALENDAR_RULE_VERSION, timeZone, monthlyCutoffs: storeLocalMonthlyCutoffs(startedAt, horizon, timeZone) };
}
