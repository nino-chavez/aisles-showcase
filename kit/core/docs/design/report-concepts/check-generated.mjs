import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const root = new URL('.', import.meta.url).pathname;
const states = ['running', 'blocked-split', 'read-positive', 'read-null', 'blocked-unmatched', 'empty', 'failure', 'dense', 'large-text', 'high-contrast'];
const expected = new Set(['build-concepts.ts', 'check-generated.mjs', 'README.md', 'data', ...['a', 'b', 'c'].flatMap((concept) => states.map((state) => `concept-${concept}-${state}.html`))]);
const files = await readdir(root);
for (const file of expected) if (!files.includes(file)) throw new Error(`Missing ${file}`);
for (const file of files.filter((file) => file.endsWith('.html'))) if (!expected.has(file)) throw new Error(`Unexpected generated document ${file}`);

const reportData = JSON.parse(await readFile(join(root, 'data', 'reports.json'), 'utf8'));
const positiveInterval = reportData.reports['read-positive'].metrics?.conversion.ci;
const nullInterval = reportData.reports['read-null'].metrics?.conversion.ci;
if (!positiveInterval || positiveInterval[0] <= 0) throw new Error('read-positive conversion interval must lie above zero');
if (!nullInterval || !(nullInterval[0] < 0 && nullInterval[1] > 0)) throw new Error('read-null conversion interval must span zero');

for (const [name, series] of Object.entries(reportData.series)) {
  const widths = series.map((item) => item.metrics.conversion.ci[1] - item.metrics.conversion.ci[0]);
  if (widths.some((width, index) => index > 0 && width > widths[index - 1])) {
    throw new Error(`${name} series has an interval that grows`);
  }
  if (series.at(-1)?.status !== 'read' || series.slice(0, -1).some((item) => item.status !== 'not_yet_decided')) {
    throw new Error(`${name} series must end with its only read`);
  }
}

const prohibitedEstimateLabel = new RegExp(['estimated', 'difference'].join('\\s+'), 'i');
function hasCompleteIntervalAxis(html) {
  return html.includes('<svg class="interval-plot"')
    && html.includes('<title>Conversion estimate:')
    && html.includes('<desc>Fixed axis from 20 percent less to 50 percent more.')
    && html.includes('class="axis"')
    && html.includes('class="zero"')
    && html.includes('class="interval-band"')
    && html.includes('class="estimate-marker"');
}
if (hasCompleteIntervalAxis('<svg class="interval-plot"><title>Conversion estimate:</title><desc>Fixed axis from 20 percent less to 50 percent more.</desc><line class="axis"/><line class="zero"/><rect class="interval-band"/></svg>')) {
  throw new Error('interval check does not reject a missing estimate marker');
}
for (const file of [...files.filter((file) => file.endsWith('.html')), 'build-concepts.ts', 'check-generated.mjs', 'README.md']) {
  const text = await readFile(join(root, file), 'utf8');
  if (prohibitedEstimateLabel.test(text)) throw new Error(`${file} contains prohibited estimate wording`);
}

for (const concept of ['a', 'b', 'c']) for (const state of states) {
  const file = `concept-${concept}-${state}.html`;
  const html = await readFile(join(root, file), 'utf8');
  if (!html.startsWith('<!doctype html>') || !html.includes('</html>')) throw new Error(`${file} is not a complete document`);
  if (!html.includes(`Concept ${concept.toUpperCase()} —`)) throw new Error(`${file} does not name its concept`);
  if ((html.match(/Generated data — not a real store's result/g) ?? []).length < 2) throw new Error(`${file} does not state generated data twice`);
  const urls = [...html.matchAll(/https:\/\/[^"'<\s)]+/g)].map((match) => match[0]);
  if (urls.some((url) => !url.startsWith('https://fonts.googleapis.com'))) throw new Error(`${file} has a non-Google-Fonts external request`);
  if ((html.match(/<p class="status(?:\s|"|$)/g) ?? []).length !== 1) throw new Error(`${file} must have exactly one status element`);
  if (html.includes('<p class="status">Read</p>') && /can still move/i.test(html)) throw new Error(`${file} says a read can still move`);
  if (!['blocked-split', 'blocked-unmatched', 'empty', 'failure'].includes(state)) {
    if (!hasCompleteIntervalAxis(html)) throw new Error(`${file} does not show a complete fixed interval axis`);
  }
  if (concept !== 'a' && !['empty', 'failure'].includes(state) && !html.includes('role="tablist"')) throw new Error(`${file} does not expose report tabs as a tablist`);
  if (['running', 'large-text', 'high-contrast'].includes(state)) {
    if (!html.includes('Not yet decided')) throw new Error(`${file} omits Not yet decided`);
    if (/significant|p =|winning/i.test(html)) throw new Error(`${file} contains pre-read decision language`);
  }
  if (state === 'blocked-split') {
    const area = /data-metric-area[\s\S]*?<\/[^>]+>/.exec(html)?.[0] ?? '';
    if (/%/.test(area)) throw new Error(`${file} shows a percentage in its metric area`);
  }
}

const reportForTimelineState = {
  running: 'running',
  'read-positive': 'read-positive',
  'read-null': 'read-null',
  dense: 'read-positive',
  'large-text': 'running',
  'high-contrast': 'running',
};
for (const [state, reportName] of Object.entries(reportForTimelineState)) {
  const file = `concept-b-${state}.html`;
  const html = await readFile(join(root, file), 'utf8');
  const match = /class="timeline-plot" data-report-series="(positive|null)" data-series-last="([^"]+)"/.exec(html);
  if (!match) throw new Error(`${file} does not show its report series`);
  const [, seriesName, lastAsOf] = match;
  const expectedSeries = reportName === 'read-null' ? 'null' : 'positive';
  if (seriesName !== expectedSeries || lastAsOf !== reportData.reports[reportName].asOf) {
    throw new Error(`${file} does not end its series at the selected report`);
  }
}
for (const concept of ['a', 'c']) {
  const html = await readFile(join(root, `concept-${concept}-dense.html`), 'utf8');
  if (!html.includes(`data-report-series="positive" data-series-last="${reportData.reports['read-positive'].asOf}"`)) {
    throw new Error(`concept-${concept}-dense.html does not show the complete positive program`);
  }
}
if (!(await readFile(join(root, 'concept-b-dense.html'), 'utf8')).includes('Report of 1 Jul 2025: visitors who arrived 1 Apr–24 May')) {
  throw new Error('timeline does not label cumulative report coverage');
}

const requireFromConsole = createRequire('kit/console/package.json');
const { chromium } = requireFromConsole('playwright');
if (process.env.REPORT_CONCEPTS_SKIP_BROWSER_CHECK === '1') {
  console.warn('skipped 390px browser overflow check by explicit environment override');
} else {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const file of files.filter((file) => file.endsWith('.html'))) {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await page.route(/^https?:/, (route) => route.abort());
      await page.goto(new URL(file, new URL('.', import.meta.url)).href, { waitUntil: 'domcontentloaded' });
      const width = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth }));
      await page.close();
      if (width.scrollWidth > width.clientWidth) throw new Error(`${file} overflows at 390px (${width.scrollWidth}px > ${width.clientWidth}px)`);
    }
  } finally {
    await browser.close();
  }
}
console.log(`checked ${states.length * 3} generated HTML files`);
