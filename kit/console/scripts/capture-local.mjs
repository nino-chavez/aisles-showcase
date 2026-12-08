// Capture the console's screens on the local stack, signed in, for rendered review (the judged-screen pattern: the
// session forming a verdict opens the frames itself). Local only: it signs in as the seeded test operator through the
// local Supabase inbox (Mailpit) and saves the session to <outDir>/auth-state.json for the next run.
//
//   npm run dev -- --port 5188 --strictPort            # in another terminal
//   node scripts/capture-local.mjs <outDir> <name>=<path>[@<width>x<height>][!full|!forced|!text200] ...
//
// Example: node scripts/capture-local.mjs /tmp/caps "reports=/stores/kibble-and-co/reports!full" "phone=/stores/kibble-and-co/reports@390x844"
// Modes: full = full-page capture; forced = forced colours and increased contrast; text200 = root font size doubled.
// Each capture prints its sideways overflow in pixels (0 means the page does not scroll sideways). The first scripted
// sign-in after a cold start can miss its email; run it again.
import { chromium } from 'playwright';
import { existsSync } from 'node:fs';
const [outDir, ...shots] = process.argv.slice(2);
// CONSOLE_BASE points at another local dev server, for example a worktree's on a second port.
const base = process.env.CONSOLE_BASE ?? 'http://localhost:5188';
const state = `${outDir}/auth-state.json`;
const browser = await chromium.launch();
let context = await browser.newContext(existsSync(state) ? { storageState: state } : {});
const probe = await context.newPage();
await probe.goto(`${base}/stores/kibble-and-co/preview`);
if (probe.url().includes('/login')) {
  // Local stack only: the sign-in link arrives in its local inbox (Mailpit).
  const inbox = 'http://127.0.0.1:54324/api/v1';
  const prior = (await (await fetch(`${inbox}/messages`)).json()).messages[0]?.ID;
  await probe.fill('input[type=email]', 'operator@kibble.test');
  await probe.click('button[type=submit]');
  let link;
  for (let i = 0; i < 30 && !link; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const m = (await (await fetch(`${inbox}/messages`)).json()).messages[0];
    if (m && m.ID !== prior) link = (await (await fetch(`${inbox}/message/${m.ID}`)).json()).Text.match(/http\S*verify\S*/)?.[0];
  }
  if (!link) throw new Error('no sign-in link arrived');
  await probe.goto(link.replace(/\)$/, ''));
  await probe.waitForLoadState('networkidle');
  if (probe.url().includes('/login')) throw new Error('sign-in did not complete');
  await context.storageState({ path: state });
}
await probe.close();
for (const shot of shots) {
  const cut = shot.indexOf('=');
  const name = shot.slice(0, cut);
  const rest = shot.slice(cut + 1);
  const bang = rest.indexOf('!');
  const mode = bang === -1 ? '' : rest.slice(bang + 1);
  const target = bang === -1 ? rest : rest.slice(0, bang);
  const at = target.lastIndexOf('@');
  const path = at === -1 ? target : target.slice(0, at);
  const size = at === -1 ? '1440x900' : target.slice(at + 1);
  const [width, height] = size.split('x').map(Number);
  const page = await context.newPage();
  await page.setViewportSize({ width, height });
  // forced: Windows-style forced colors plus prefers-contrast: more. text200: root font size doubled, a stand-in for
  // the browser's text-size setting, which Playwright cannot set.
  if (mode === 'forced') await page.emulateMedia({ forcedColors: 'active', contrast: 'more' });
  if (mode === 'text200') await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = '200%'; }));
  const fullPage = mode.includes('full');
  await page.goto(`${base}${path}`);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(400);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.screenshot({ path: `${outDir}/${name}.png`, fullPage });
  console.log(name, `${width}x${height}`, 'sideways overflow', overflow);
  await page.close();
}
await browser.close();
