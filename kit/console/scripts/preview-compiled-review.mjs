// Test-only rendered check of the actual route component, fed by saved output
// from Core's AISLES_REVIEW_ACCEPTANCE run. This is not an authenticated app
// server. No production hooks, bindings or credentials are loaded.
// Usage: node scripts/preview-compiled-review.mjs <data-dir> <capture-dir> [--serve]
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { chromium } from 'playwright';

const [dataDir, captureDir, mode] = process.argv.slice(2);
assert.ok(dataDir && captureDir, 'Explicit synthetic acceptance data and capture directories are required.');
const states = ['ready', 'comparison-unavailable', 'denied'];
const data = Object.fromEntries(await Promise.all(states.map(async name => [name, JSON.parse(await readFile(resolve(dataDir, `${name}.json`), 'utf8'))])));
assert.equal(data.ready.view.kind, 'ready');
assert.equal(data.ready.view.review.draft.review, null);
assert.equal(data.ready.view.review.draft.validation.rendered, null);
const root = process.cwd();
const fontLink = (await readFile(resolve(root, 'src/app.html'), 'utf8')).match(/<link href="https:\/\/fonts\.googleapis\.com\/css2\?[^"]+" rel="stylesheet" \/>/)?.[0] ?? '';
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${fontLink}</head><body><div id="app"></div><script type="module" src="/@id/virtual:compiled-review"></script></body></html>`;
const server = await createServer({ configFile: false, root, plugins: [svelte(), {
  name: 'synthetic-compiled-review',
  resolveId(id) { if (id === 'virtual:compiled-review') return '\0compiled-review'; },
  load(id) {
    if (id === '\0compiled-review') return `import {mount} from 'svelte'; import Page from '/src/routes/stores/[clientId]/drafts/[jobId]/+page.svelte'; const states=${JSON.stringify(data)}; const state=new URL(location.href).searchParams.get('state')||'ready'; if(!Object.hasOwn(states,state))throw new Error('Unknown test state'); mount(Page,{target:document.getElementById('app'),props:{data:states[state]}});`;
  },
  configureServer(vite) { vite.middlewares.use(async (req, res, next) => {
    if (new URL(req.url, 'http://127.0.0.1').pathname !== '/') return next();
    res.setHeader('Content-Type', 'text/html'); res.end(await vite.transformIndexHtml(req.url, html));
  }); },
}], resolve: { alias: { '$lib': resolve(root, 'src/lib') } }, server: { host: '127.0.0.1', port: 5198, strictPort: true, fs: { allow: [root, resolve(root, 'node_modules/aisles-core')] } } });
await server.listen();
let browser;
try {
  await mkdir(captureDir, { recursive: true });
  browser = await chromium.launch();
  const results = [];
  const page = await browser.newPage();
  for (const [state, width, height] of [['ready',1440,900],['ready',390,844],['comparison-unavailable',1440,900],['denied',390,844]]) {
    await page.setViewportSize({ width, height });
    await page.goto(`http://127.0.0.1:5198/?state=${state}`); await page.waitForLoadState('networkidle');
    await page.locator('h1').waitFor();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.equal(overflow, 0, `${state} sideways overflow`);
    const file = `${state}-${width}.png`;
    await page.screenshot({ path: resolve(captureDir, file), fullPage: false });
    results.push({ state, width, height, overflow, file });
    if (state === 'ready') {
      assert.ok((await page.locator('body').textContent()).includes(data.ready.view.facts.version));
      await page.getByRole('gridcell').first().click();
      await page.getByTestId('draft-panel').waitFor({state:'visible'});
      if (width === 390) assert.equal(await page.getByTestId('draft-panel').evaluate(el => el === document.activeElement), true);
      await page.screenshot({ path: resolve(captureDir, `panel-${width}.png`), fullPage: false });
      await page.keyboard.press('Escape'); assert.equal(await page.getByTestId('draft-panel').count(), 0);
    }
  }
  // Negative control: the overflow check must see a known defect.
  await page.evaluate(() => { const el = document.createElement('div'); el.style.cssText='width:2000px;height:10px;background:red'; document.body.append(el); });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) > 0);
  await writeFile(resolve(captureDir, 'capture.json'), JSON.stringify({ source: 'actual local synthetic compiler output through Console loader', limit: 'route component rendering; authentication and downloads exercised by separate acceptance', results, overflowNegativeControl: true, panelOpenEscape: true }, null, 2));
  console.log(JSON.stringify({ captures: captureDir, server: mode === '--serve' ? 'http://127.0.0.1:5198' : 'stopped' }));
} finally { await browser?.close(); if (mode !== '--serve') await server.close(); }
if (mode === '--serve') {
  const stop = async () => { await server.close(); process.exit(0); };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
}
