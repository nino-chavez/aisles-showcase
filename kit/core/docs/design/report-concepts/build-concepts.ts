import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { computeRead, type ReadInput, type ReadOrder, type ReadReport, type ReadVisitor } from '../../../src/analysis/read.js';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'data');
const concepts = ['a', 'b', 'c'] as const;
const states = ['running', 'blocked-split', 'read-positive', 'read-null', 'blocked-unmatched', 'empty', 'failure', 'dense', 'large-text', 'high-contrast'] as const;
type State = (typeof states)[number];

const config = { holdoutShare: 0.1, conversionWindowDays: 7, refundWindowDays: 30, horizon: '2026-05-01' };
const seed = 23091991;
const programStart = '2025-04-01T12:00:00.000Z';
const finalReadAt = '2026-05-31T00:00:00.000Z';
const esc = (value: string) => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
const json = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');
const pct = (value: number, digits = 0) => `${Math.abs(value * 100).toFixed(digits)}%`;
const money = (value: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value);
const reportDate = (iso: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(iso));
const monthDay = (iso: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(iso));
const reportTick = (iso: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: '2-digit', timeZone: 'UTC' }).format(new Date(iso));

function rows(controlVisitors: number, kitVisitors: number, controlConverters: number, kitConverters: number, start = '2026-01-01T00:00:00.000Z') {
  const visitors: ReadVisitor[] = [];
  const orders: ReadOrder[] = [];
  for (const [group, count, converters] of [['control', controlVisitors, controlConverters], ['kit', kitVisitors, kitConverters]] as const) {
    for (let index = 0; index < count; index += 1) {
      const visitorHash = `${seed}-${group}-${index}`;
      visitors.push({ visitorHash, group, groupsSeen: 1, entryAt: start });
      if (index < converters) {
        const entry = new Date(start);
        const placedAt = new Date(entry.getTime() + (1 + (index % 5)) * 24 * 60 * 60 * 1_000).toISOString();
        const maturesAt = new Date(entry.getTime() + 36 * 24 * 60 * 60 * 1_000).toISOString();
        orders.push({ visitorHash, group, placedAt, value: 40 + ((index * 7 + (group === 'kit' ? 3 : 0)) % 21), currency: 'USD', status: 'matured', maturesAt });
      }
    }
  }
  return { visitors, orders };
}

function report(asOf: string, controlVisitors: number, kitVisitors: number, controlConverters: number, kitConverters: number, unjoined = 0, start = '2026-01-01T00:00:00.000Z'): ReadReport {
  const generated = rows(controlVisitors, kitVisitors, controlConverters, kitConverters, start);
  for (let index = 0; index < unjoined; index += 1) generated.orders.push({ visitorHash: null, group: null, placedAt: new Date(new Date(start).getTime() + 3 * 24 * 60 * 60 * 1_000).toISOString(), value: 40 + (index % 21), currency: 'USD', status: 'matured', maturesAt: new Date(new Date(start).getTime() + 36 * 24 * 60 * 60 * 1_000).toISOString() });
  const input: ReadInput = { asOf, config, currency: 'USD', plannedReports: 4, ...generated };
  return computeRead(input);
}

interface Program {
  visitors: ReadVisitor[];
  orders: ReadOrder[];
}

function program(kitConvertersPerThousand: number): Program {
  const visitors: ReadVisitor[] = [];
  const orders: ReadOrder[] = [];
  const startAt = new Date(programStart).getTime();
  const endAt = new Date(`${config.horizon}T00:00:00.000Z`).getTime();
  let controlIndex = 0;
  let kitIndex = 0;

  for (let entryAt = startAt; entryAt < endAt; entryAt += 24 * 60 * 60 * 1_000) {
    for (const [group, count] of [['control', 100], ['kit', 900]] as const) {
      for (let index = 0; index < count; index += 1) {
        const groupIndex = group === 'control' ? controlIndex++ : kitIndex++;
        const visitorHash = `${seed}-${kitConvertersPerThousand}-${group}-${groupIndex}`;
        const entry = new Date(entryAt);
        visitors.push({ visitorHash, group, groupsSeen: 1, entryAt: entry.toISOString() });
        const converts = group === 'control'
          ? groupIndex % 1_000 < 20
          : groupIndex % 1_000 < kitConvertersPerThousand;
        if (converts) {
          orders.push({
            visitorHash,
            group,
            placedAt: new Date(entryAt + (1 + (groupIndex % 5)) * 24 * 60 * 60 * 1_000).toISOString(),
            value: 40 + ((groupIndex * 7 + (group === 'kit' ? 3 : 0)) % 21),
            currency: 'USD',
            status: 'matured',
            maturesAt: new Date(entryAt + 36 * 24 * 60 * 60 * 1_000).toISOString(),
          });
        }
      }
    }
  }
  return { visitors, orders };
}

function programReport(input: Program, asOf: string): ReadReport {
  return computeRead({ asOf, config, currency: 'USD', plannedReports: 4, ...input });
}

function assertStatus(name: string, value: ReadReport, expected: ReadReport['status']) {
  if (value.status !== expected) throw new Error(`${name}: expected ${expected}, got ${value.status}`);
  return value;
}

const positiveProgram = program(23);
const nullProgram = program(20);
const monthlyAsOf = Array.from({ length: 12 }, (_, index) => new Date(Date.UTC(2025, 5 + index, 1)).toISOString());
const positiveSeries = [...monthlyAsOf.map((asOf) => programReport(positiveProgram, asOf)), programReport(positiveProgram, finalReadAt)];
const nullSeries = [...monthlyAsOf.map((asOf) => programReport(nullProgram, asOf)), programReport(nullProgram, finalReadAt)];
const running = assertStatus('running', positiveSeries[9]!, 'not_yet_decided');
const blockedSplit = assertStatus('blocked-split', report('2026-06-01T00:00:00.000Z', 1400, 9000, 35, 225, 0, '2026-04-01T00:00:00.000Z'), 'blocked_srm');
const readPositive = assertStatus('read-positive', positiveSeries.at(-1)!, 'read');
const readNull = assertStatus('read-null', nullSeries.at(-1)!, 'read');
const blockedUnmatched = assertStatus('blocked-unmatched', report('2026-06-01T00:00:00.000Z', 36000, 324000, 720, 7452, 500, '2026-04-01T00:00:00.000Z'), 'blocked_unjoined');

const generatedViews = {
  delivery: { eligible: 0.984, fallback: 0.016, latency: 143, cache: 0.862 },
  cost: { decisions: 482, delivery: 318, cache: 74, review: 126 },
  trust: { explanations: 438, incidents: 2, pauses: 1, restores: 1 },
};

const data = {
  store: 'Kibble & Co.',
  seed,
  config,
  reports: { running, 'blocked-split': blockedSplit, 'read-positive': readPositive, 'read-null': readNull, 'blocked-unmatched': blockedUnmatched },
  series: { positive: positiveSeries, null: nullSeries },
  generatedViews,
};

function status(reportValue: ReadReport): string {
  if (reportValue.status === 'blocked_srm') return 'Blocked: the split between groups is off';
  if (reportValue.status === 'blocked_unjoined') return 'Blocked: too many orders we could not match';
  if (reportValue.status === 'read') return 'Read';
  return 'Not yet decided';
}

function resultSentence(reportValue: ReadReport): string {
  if (reportValue.status === 'blocked_srm') return 'No estimate is shown. Check the assignment path, then run the report again.';
  if (reportValue.status === 'blocked_unjoined') return 'No estimate is shown. Match the outstanding orders before deciding what happened.';
  if (reportValue.status === 'not_yet_decided') {
    const metric = reportValue.metrics!.conversion;
    const [lower, upper] = metric.ci;
    return `Not yet decided. So far kit visitors order about ${pct(metric.expected)} ${metric.expected < 0 ? 'less' : 'more'} often, somewhere between ${pct(lower)} ${lower < 0 ? 'less' : 'more'} and ${pct(upper)} ${upper < 0 ? 'less' : 'more'}.`;
  }
  const metric = reportValue.metrics!.conversion;
  const [lower, upper] = metric.ci;
  if (lower > 0) return `Kit visitors ordered ${pct(metric.expected)} more often (between ${pct(lower)} and ${pct(upper)} more).`;
  if (upper < 0) return `Kit visitors ordered ${pct(metric.expected)} less often (between ${pct(upper)} and ${pct(lower)} less).`;
  return `No clear difference: the kit's effect is somewhere between ${pct(lower)} less and ${pct(upper)} more.`;
}

function interval(reportValue: ReadReport) {
  const metric = reportValue.metrics!.conversion;
  const [lower, upper] = metric.ci;
  const axisLow = -0.2;
  const axisHigh = 0.5;
  const x = (value: number) => 50 + ((Math.max(axisLow, Math.min(axisHigh, value)) - axisLow) / (axisHigh - axisLow)) * 600;
  const lowX = x(lower);
  const highX = x(upper);
  const pointX = x(metric.expected);
  const zeroX = x(0);
  const words = `The interval runs from ${pct(lower)} ${lower < 0 ? 'less' : 'more'} to ${pct(upper)} ${upper < 0 ? 'less' : 'more'}; zero means no difference.`;
  return `<section class="interval"><svg class="interval-plot" viewBox="0 0 700 78" role="img"><title>Conversion estimate: ${pct(metric.expected)} ${metric.expected < 0 ? 'less' : 'more'} often</title><desc>Fixed axis from 20 percent less to 50 percent more. ${words}</desc><line class="axis" x1="50" y1="40" x2="650" y2="40"/><line class="zero" x1="${zeroX}" y1="12" x2="${zeroX}" y2="56"/><rect class="interval-band" x="${lowX}" y="31" width="${Math.max(2, highX - lowX)}" height="18" rx="2"/><line class="estimate-marker" x1="${pointX}" y1="23" x2="${pointX}" y2="57"/><circle class="estimate-point" cx="${pointX}" cy="40" r="5"/><text x="50" y="73" text-anchor="start">−20%</text><text x="${zeroX}" y="10" text-anchor="middle">no difference</text><text x="650" y="73" text-anchor="end">+50%</text></svg><p>${words}</p></section>`;
}

function evidence(reportValue: ReadReport) {
  const kitShare = (reportValue.arms.kit.n / (reportValue.arms.kit.n + reportValue.arms.control.n)) * 100;
  const controlShare = 100 - kitShare;
  return `<section class="evidence" id="evidence-groups"><h2>What this rests on</h2><dl><div><dt>Visitors per group</dt><dd>${reportValue.arms.kit.n.toLocaleString()} kit · ${reportValue.arms.control.n.toLocaleString()} holdout</dd></div><div><dt>Matured orders</dt><dd>${reportValue.diagnostics.joinedOrdersByArm.kit.toLocaleString()} kit · ${reportValue.diagnostics.joinedOrdersByArm.control.toLocaleString()} holdout</dd></div><div><dt>Split check</dt><dd>Passed: observed ${kitShare.toFixed(1)}% kit / ${controlShare.toFixed(1)}% holdout, as planned.</dd></div><div><dt>Unmatched-order bound</dt><dd>${reportValue.unjoinedBound!.orders} unmatched orders; not binding.</dd></div></dl></section>`;
}

function secondary(reportValue: ReadReport) {
  const metrics = reportValue.metrics!;
  const direction = (value: number) => value < 0 ? 'lower' : 'higher';
  return `<section class="secondary"><h2>Other Value measures</h2><p>Revenue per visitor: about ${pct(metrics.revenuePerVisitor.expected)} ${direction(metrics.revenuePerVisitor.expected)} for kit visitors (secondary, not powered to decide anything).</p><p>Average order value: about ${pct(metrics.averageOrderValue.expected)} ${direction(metrics.averageOrderValue.expected)} for kit visitors (secondary, not powered to decide anything).</p><p class="diagnostic">Visitors seen in both groups, left out: ${reportValue.diagnostics.visitorsExcludedMixedGroup}</p></section>`;
}

function generatedSections() {
  return `<section class="generated"><h2>Delivery</h2><p><b>Generated figures — not measured:</b> ${pct(generatedViews.delivery.eligible)} eligible, ${generatedViews.delivery.latency} ms typical response, ${pct(generatedViews.delivery.cache)} cache use. These are diagnostics, not causal.</p></section><section class="generated"><h2>Cost</h2><p><b>Generated figures — not measured:</b> ${money(generatedViews.cost.decisions)} decision work, ${money(generatedViews.cost.delivery)} delivery work, ${money(generatedViews.cost.cache)} cache work. These are diagnostics, not causal.</p></section><section class="generated"><h2>Trust</h2><p><b>Generated figures — not measured:</b> ${generatedViews.trust.explanations} explanations, ${generatedViews.trust.incidents} incidents, ${generatedViews.trust.pauses} pause. These are diagnostics, not causal.</p></section>`;
}

function blocked(reportValue: ReadReport) {
  const split = reportValue.status === 'blocked_srm';
  if (split) {
    const kit = reportValue.arms.kit.n;
    const holdout = reportValue.arms.control.n;
    const kitShare = ((kit / (kit + holdout)) * 100).toFixed(1);
    const holdoutShare = (100 - Number(kitShare)).toFixed(1);
    return `<section class="blocked"><h2>What this means</h2><p>Planned: 90% kit / 10% holdout. Observed: ${kitShare}% kit / ${holdoutShare}% holdout (${kit.toLocaleString()} and ${holdout.toLocaleString()} visitors).</p><p>The observed assignment is off, so no metric is safe to read.</p><p>Next: check the assignment path, then run the report again.</p></section>`;
  }
  return `<section class="blocked"><h2>What this means</h2><p>The unmatched-order bound could change the conclusion, so no metric is safe to read.</p><p>Next: match the outstanding orders before deciding what happened.</p></section>`;
}

function answerSheet(reportValue: ReadReport, state: State) {
  if (state === 'empty') return `<main class="empty"><p class="status">No report yet</p><h2>No report yet</h2><p>The program has started. The first month has not closed.</p></main>`;
  if (state === 'failure') return `<main class="empty"><p class="status blocked-status">Report unavailable</p><h2>Report unavailable</h2><p>This stored report is corrupt or was produced by an unknown core version. No figures are shown.</p></main>`;
  if (reportValue.status.startsWith('blocked')) return `<main><p class="status blocked-status">${status(reportValue)}</p>${blocked(reportValue)}</main>`;
  return `<main><p class="status">${status(reportValue)}</p><h1>${resultSentence(reportValue)}</h1><div data-metric-area>${interval(reportValue)}${evidence(reportValue)}${secondary(reportValue)}</div>${history(reportValue, state)}${generatedSections()}</main>`;
}

function reportLabel(reportValue: ReadReport) {
  const latestEligibleArrival = new Date(new Date(reportValue.cutoff).getTime() - config.conversionWindowDays * 24 * 60 * 60 * 1_000 - 1);
  return `Report of ${reportDate(reportValue.asOf)}: visitors who arrived ${monthDay(programStart)}–${monthDay(latestEligibleArrival.toISOString())}`;
}

function timelineItems(reportValue: ReadReport, state: State) {
  const series = state === 'read-null' ? nullSeries : positiveSeries;
  return series.filter((item) => item.asOf <= reportValue.asOf);
}

function timelineChart(items: ReadReport[], series: 'positive' | 'null') {
  const low = -0.2;
  const high = 0.5;
  const y = (value: number) => 30 + ((high - Math.max(low, Math.min(high, value))) / (high - low)) * 140;
  const x = (index: number) => 58 + (index * 610) / Math.max(1, items.length - 1);
  const marks = items.map((item, index) => {
    const metric = item.metrics!.conversion;
    const [lower, upper] = metric.ci;
    const pointX = x(index);
    return `<g><title>${reportLabel(item)}: ${resultSentence(item)}</title><line class="report-interval" x1="${pointX}" y1="${y(lower)}" x2="${pointX}" y2="${y(upper)}"/><line class="report-cap" x1="${pointX - 5}" y1="${y(lower)}" x2="${pointX + 5}" y2="${y(lower)}"/><line class="report-cap" x1="${pointX - 5}" y1="${y(upper)}" x2="${pointX + 5}" y2="${y(upper)}"/><circle class="report-point" cx="${pointX}" cy="${y(metric.expected)}" r="4"/><text class="report-date" x="${pointX}" y="216" text-anchor="end" transform="rotate(-35 ${pointX} 216)">${esc(reportTick(item.asOf))}</text></g>`;
  }).join('');
  return `<svg class="timeline-plot" data-report-series="${series}" data-series-last="${items.at(-1)!.asOf}" viewBox="0 0 720 235" role="img"><title>Conversion estimates by report date</title><desc>Each vertical bar is an estimate interval. Each circle is that report's point estimate. The horizontal zero line marks no difference.</desc><line class="plot-axis" x1="58" y1="30" x2="58" y2="170"/><line class="plot-axis" x1="58" y1="170" x2="668" y2="170"/><line class="plot-zero" x1="58" y1="${y(0)}" x2="668" y2="${y(0)}"/><text x="50" y="34" text-anchor="end">+50%</text><text x="50" y="${y(0) + 4}" text-anchor="end">0%</text><text x="50" y="174" text-anchor="end">−20%</text><text x="712" y="${y(0) + 4}" text-anchor="end">no difference</text>${marks}</svg>`;
}

function history(reportValue: ReadReport, state: State) {
  if (state !== 'dense') return '';
  const items = positiveSeries.filter((item) => item.asOf <= reportValue.asOf);
  return `<section class="history"><h2>Reports over time</h2><div class="chart">${timelineChart(items, 'positive')}</div><p>Each monthly report reads the same program through its own cutoff. The last point is the one read.</p></section>`;
}

function tabs(prefix: string) {
  return `<nav class="tabs" role="tablist" aria-label="Report view"><button id="${prefix}-value-tab" role="tab" aria-selected="true" aria-controls="${prefix}-value" tabindex="0">Value</button><button id="${prefix}-delivery-tab" role="tab" aria-selected="false" aria-controls="${prefix}-delivery" tabindex="-1">Delivery</button><button id="${prefix}-cost-tab" role="tab" aria-selected="false" aria-controls="${prefix}-cost" tabindex="-1">Cost</button><button id="${prefix}-trust-tab" role="tab" aria-selected="false" aria-controls="${prefix}-trust" tabindex="-1">Trust</button></nav>`;
}

function generatedPanels(prefix: string) {
  return `<section id="${prefix}-delivery" class="view-panel generated" role="tabpanel" aria-labelledby="${prefix}-delivery-tab" hidden><h2>Delivery</h2><p><b>Generated figures — not measured:</b> ${pct(generatedViews.delivery.eligible)} eligible, ${generatedViews.delivery.latency} ms typical response, ${pct(generatedViews.delivery.cache)} cache use. These are diagnostics, not causal.</p></section><section id="${prefix}-cost" class="view-panel generated" role="tabpanel" aria-labelledby="${prefix}-cost-tab" hidden><h2>Cost</h2><p><b>Generated figures — not measured:</b> ${money(generatedViews.cost.decisions)} decision work, ${money(generatedViews.cost.delivery)} delivery work, ${money(generatedViews.cost.cache)} cache work. These are diagnostics, not causal.</p></section><section id="${prefix}-trust" class="view-panel generated" role="tabpanel" aria-labelledby="${prefix}-trust-tab" hidden><h2>Trust</h2><p><b>Generated figures — not measured:</b> ${generatedViews.trust.explanations} explanations, ${generatedViews.trust.incidents} incidents, ${generatedViews.trust.pauses} pause. These are diagnostics, not causal.</p></section>`;
}

function timeline(reportValue: ReadReport, state: State) {
  if (state === 'empty' || state === 'failure') return answerSheet(reportValue, state);
  const items = timelineItems(reportValue, state);
  const prefix = `timeline-${state}`;
  const rail = items.map((item) => `<button${item === reportValue ? ' aria-current="true"' : ''}>${esc(reportLabel(item))}</button>`).join('');
  if (reportValue.status.startsWith('blocked')) return `<main class="timeline-layout"><aside class="rail"><h2>Reports</h2>${rail}</aside><section><p class="status blocked-status">${status(reportValue)}</p>${tabs(prefix)}<section id="${prefix}-value" class="view-panel" role="tabpanel" aria-labelledby="${prefix}-value-tab">${blocked(reportValue)}</section>${generatedPanels(prefix)}</section></main>`;
  const series = state === 'read-null' ? 'null' : 'positive';
  return `<main class="timeline-layout"><aside class="rail"><h2>Reports</h2>${rail}</aside><section><p class="status">${status(reportValue)}</p><h1>${resultSentence(reportValue)}</h1>${tabs(prefix)}<section id="${prefix}-value" class="view-panel" role="tabpanel" aria-labelledby="${prefix}-value-tab"><div data-metric-area><div class="chart">${timelineChart(items, series)}</div><p>Each vertical bar shows that report’s interval. Its point marks the estimate; the zero line means no difference.</p>${interval(reportValue)}${evidence(reportValue)}</div></section>${generatedPanels(prefix)}</section></main>`;
}

function briefing(reportValue: ReadReport, state: State) {
  if (state === 'empty' || state === 'failure') return answerSheet(reportValue, state);
  const prefix = `briefing-${state}`;
  if (reportValue.status.startsWith('blocked')) return `<main class="briefing"><section><p class="status blocked-status">${status(reportValue)}</p>${tabs(prefix)}<section id="${prefix}-value" class="view-panel" role="tabpanel" aria-labelledby="${prefix}-value-tab">${blocked(reportValue)}</section>${generatedPanels(prefix)}</section><aside><h2>Evidence</h2><p>No metric is available while this report is blocked.</p></aside></main>`;
  const metric = reportValue.metrics!.conversion;
  const [lower, upper] = metric.ci;
  const kitShare = ((reportValue.arms.kit.n / (reportValue.arms.kit.n + reportValue.arms.control.n)) * 100).toFixed(1);
  const uncertainty = reportValue.status === 'read'
    ? `We do not know why visitors behaved this way, whether it will hold in another four months, or the exact effect within the ${pct(lower)} ${lower < 0 ? 'less' : 'more'} to ${pct(upper)} ${upper < 0 ? 'less' : 'more'} interval.`
    : `We do not know the final effect yet. This running estimate can still move before the read.`;
  const change = reportValue.status === 'read'
    ? 'This is the one read: nothing more is added to it.'
    : 'More mature orders, a failed split check, or unmatched orders that change the bound.';
  return `<main class="briefing"><section><p class="status">${status(reportValue)}</p><h1>Review call briefing</h1>${tabs(prefix)}<section id="${prefix}-value" class="view-panel" role="tabpanel" aria-labelledby="${prefix}-value-tab"><article><h2>What we know</h2><p><a href="#evidence-estimate">${resultSentence(reportValue)}</a> It rests on <a href="#evidence-groups">${reportValue.arms.kit.n.toLocaleString()} kit visitors and ${reportValue.arms.control.n.toLocaleString()} holdout visitors</a>. <a href="#evidence-groups">The split check passed: ${kitShare}% kit, as planned.</a></p></article><article><h2>What we don’t know yet</h2><p>${uncertainty}</p></article><article><h2>What would change this</h2><p>${change}</p></article>${history(reportValue, state)}</section>${generatedPanels(prefix)}</section><aside><h2>Evidence</h2><div data-metric-area><div id="evidence-estimate">${interval(reportValue)}</div>${evidence(reportValue)}${secondary(reportValue)}</div><p class="generated-note">Delivery, Cost and Trust are generated figures, not measured results.</p></aside></main>`;
}

function page(concept: typeof concepts[number], state: State): string {
  const reportValue = state === 'read-positive' || state === 'dense' ? readPositive : state === 'read-null' ? readNull : state === 'blocked-split' ? blockedSplit : state === 'blocked-unmatched' ? blockedUnmatched : running;
  const body = concept === 'a' ? answerSheet(reportValue, state) : concept === 'b' ? timeline(reportValue, state) : briefing(reportValue, state);
  const title = concept === 'a' ? 'Answer sheet' : concept === 'b' ? 'Timeline' : 'Briefing';
  const theme = state === 'large-text' ? 'large-text' : state === 'high-contrast' ? 'high-contrast' : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Concept ${concept.toUpperCase()} — ${title}</title><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Barlow:wght@400;600;700&family=Barlow+Condensed:wght@500;600&display=swap"><style>
:root{--ground:#f4f5f7;--paper:#fff;--ink:#1a1f25;--muted:#59626d;--line:#e1e4e9;--pine:#176b4f;--wash:#e6f0eb}*{box-sizing:border-box;min-width:0}body{margin:0;background:var(--ground);color:var(--ink);font:16px/1.5 Barlow,Arial,sans-serif}button{font:inherit;color:inherit;background:var(--paper);border:1px solid var(--line);padding:8px;text-align:left;cursor:pointer}button:focus-visible,a:focus-visible{outline:3px solid var(--pine);outline-offset:3px}.shell{max-width:1380px;margin:auto;padding:22px 28px}.top{border-bottom:1px solid var(--line);padding-bottom:14px}.eyebrow{font:600 12px/1 Barlow Condensed,Arial,sans-serif;letter-spacing:.11em;text-transform:uppercase;color:var(--pine)}.top h1{font:600 30px/1 Barlow Condensed,Arial,sans-serif;margin:5px 0}.top p{margin:0;color:var(--muted)}main{padding-top:22px;min-width:0}.status{font-weight:700;color:var(--pine);margin:0 0 5px}.blocked-status{color:var(--ink)}h1,h2{font-family:Barlow Condensed,Arial,sans-serif;line-height:1.08}main>h1{font-size:36px;max-width:850px;margin:0 0 20px}.interval{border-block:1px solid var(--line);padding:16px 0}.interval p{margin:10px 0 0}.interval-plot{display:block;max-width:700px;width:100%;height:auto}.axis,.plot-axis{stroke:var(--muted);stroke-width:1.5}.zero,.plot-zero{stroke:var(--ink);stroke-width:1.5;stroke-dasharray:3 3}.interval-band{fill:var(--wash);stroke:var(--pine);stroke-width:1.5}.estimate-marker{stroke:var(--pine);stroke-width:3}.estimate-point,.report-point{fill:var(--paper);stroke:var(--pine);stroke-width:2}.interval-plot text,.timeline-plot text{fill:var(--muted);font:600 12px Barlow,Arial,sans-serif}.evidence{padding:16px 0;border-bottom:1px solid var(--line)}.evidence h2,.secondary h2,.generated h2,.history h2{font-size:22px;margin:0 0 8px}.evidence dl{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin:0}.evidence dt{font-size:13px;color:var(--muted)}.evidence dd{margin:3px 0 0;font-weight:600}.secondary,.generated,.history{padding:16px 0;border-bottom:1px solid var(--line)}.secondary p,.generated p,.history p{margin:0}.diagnostic,.generated-note{font-size:14px;color:var(--muted);margin-top:8px!important}.blocked{max-width:700px;border-top:1px solid var(--line);padding-top:16px}.blocked h2{font-size:28px}.empty{max-width:620px;margin:100px auto;padding:26px;background:var(--paper);border:1px solid var(--line)}.empty h2{font-size:32px}.timeline-layout{display:grid;grid-template-columns:280px minmax(0,1fr);gap:28px}.timeline-layout>*{min-width:0}.rail{border-right:1px solid var(--line);display:grid;align-content:start;gap:7px;padding-right:16px;min-width:0}.rail h2{margin:0 0 6px}.rail button{font-size:13px}.rail [aria-current]{border-color:var(--pine);box-shadow:inset 3px 0 var(--pine)}.chart{border:1px solid var(--line);background:var(--paper);margin:12px 0;padding:8px;min-width:0}.timeline-plot{display:block;min-width:0;width:100%;height:auto}.report-interval,.report-cap{stroke:var(--pine);stroke-width:2}.report-date{font-size:11px!important}.tabs{display:flex;gap:7px;flex-wrap:wrap;margin:16px 0}.tabs [aria-selected="true"]{background:var(--wash);border-color:var(--pine);font-weight:700}.briefing{display:grid;grid-template-columns:minmax(0,1fr) minmax(350px,.8fr);gap:38px}.briefing>*{min-width:0}.briefing article{border-top:1px solid var(--line);padding:13px 0}.briefing article h2{font-size:24px;margin:0}.briefing article p{margin:5px 0 0}.briefing article a{color:inherit;text-decoration-color:var(--pine);text-decoration-thickness:2px;text-underline-offset:3px}.briefing aside{border-left:1px solid var(--line);padding-left:26px}.notice{margin-top:14px;color:var(--muted);font-size:14px}.large-text{font-size:200%}.large-text .shell{max-width:1600px}.high-contrast{--ground:#fff;--paper:#fff;--ink:#000;--muted:#111;--line:#000;--pine:#004d37;--wash:#d7f4e6}@media(max-width:700px){.shell{padding:15px}.top .eyebrow{margin-bottom:8px}.evidence dl{grid-template-columns:1fr 1fr}.timeline-layout,.briefing{grid-template-columns:1fr}.rail,.briefing aside{border:0;padding:0}.rail{display:flex;overflow-x:auto;gap:8px;padding-bottom:14px;border-bottom:1px solid var(--line);scroll-snap-type:x mandatory}.rail h2{flex:0 0 100%}.rail button{flex:0 0 255px;scroll-snap-align:start}main>h1{font-size:31px}}@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto!important}}</style></head><body class="${theme}"><div class="shell"><header class="top"><div><div class="eyebrow">Aisles / Reports</div><h1>Concept ${concept.toUpperCase()} — ${title}</h1><p>Kibble &amp; Co. · Generated data — not a real store's result</p></div></header>${body}<footer class="notice">Generated data — not a real store's result. Value figures come from the fixed seed through computeRead; Delivery, Cost and Trust figures are generated.</footer></div><script>document.querySelectorAll('[role="tablist"]').forEach((list)=>{const tabs=[...list.querySelectorAll('[role="tab"]')];const select=(tab)=>{tabs.forEach((item)=>{const selected=item===tab;item.setAttribute('aria-selected',String(selected));item.tabIndex=selected?0:-1;document.getElementById(item.getAttribute('aria-controls')).hidden=!selected;});};tabs.forEach((tab,index)=>{tab.addEventListener('click',()=>select(tab));tab.addEventListener('keydown',(event)=>{let next=index;if(event.key==='ArrowRight'||event.key==='ArrowDown')next=(index+1)%tabs.length;else if(event.key==='ArrowLeft'||event.key==='ArrowUp')next=(index+tabs.length-1)%tabs.length;else if(event.key==='Home')next=0;else if(event.key==='End')next=tabs.length-1;else return;event.preventDefault();tabs[next].focus();select(tabs[next]);});});});</script></body></html>`;
}

async function main() {
  await mkdir(out, { recursive: true });
  await writeFile(join(out, 'reports.json'), `${JSON.stringify(data, null, 2)}\n`);
  for (const concept of concepts) for (const state of states) await writeFile(join(here, `concept-${concept}-${state}.html`), page(concept, state));
}
await main();
