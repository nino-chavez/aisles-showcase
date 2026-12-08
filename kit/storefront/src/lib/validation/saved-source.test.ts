import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it } from 'vitest';
import { verifyCompileSource } from 'aisles-core/compile-jobs';
import { writeCompiledDraftValidation } from './command.js';
import { savedSourceFixture } from './fixtures/saved-source.js';
import { renderLayouts } from './render-layouts.js';

const directories: string[] = [];
afterEach(async () => { for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true }); });

it('binds the saved raw snapshot to the compiled table and rejects changed source', async () => {
 const f = savedSourceFixture();
 expect(await verifyCompileSource(f.snapshot, f.table)).not.toBeNull();
 expect(await verifyCompileSource(new TextEncoder().encode(JSON.stringify({ ...f.source, asOf: '2026-10-04' })), f.table)).toBeNull();
 const wrong = structuredClone(f.table); wrong.clientId = 'different-store';
 expect(await verifyCompileSource(f.snapshot, wrong)).toBeNull();
});

it('renders exact saved text rather than reference text', () => {
 const f = savedSourceFixture(source => { for (const copy of source.copyVariants) if (copy.slot.pageType === 'home' && copy.slot.zoneId === 'hero' && copy.slot.slotId === 'headline') copy.text = 'SYNTHETIC SAVED COPY PROBE'; });
 const layouts = renderLayouts(f.table, f.source);
 expect(layouts.layouts.length).toBeGreaterThan(0);
 expect(layouts.layouts.filter(layout => layout.pageType === 'home').some(layout => layout.html.includes('SYNTHETIC SAVED COPY PROBE'))).toBe(true);
 expect(renderLayouts(f.table).layouts.some(layout => layout.html.includes('SYNTHETIC SAVED COPY PROBE'))).toBe(false);
});

it('writes passing evidence only after saved source verification and preserves the changed words', { timeout: 20_000 }, async () => {
 const directory = await realpath(await mkdtemp(join(tmpdir(), 'aisles-saved-source-'))); directories.push(directory);
 const f = savedSourceFixture(source => { for (const copy of source.copyVariants) if (copy.slot.pageType === 'home' && copy.slot.zoneId === 'hero' && copy.slot.slotId === 'headline') copy.text = 'SYNTHETIC SAVED COPY PROBE'; });
 const tablePath = join(directory, 'table.json'); const sourcePath = join(directory, 'source.json');
 await writeFile(tablePath, f.draft); await writeFile(sourcePath, f.snapshot);
 const result = await writeCompiledDraftValidation(tablePath, join(directory, 'result'), f.table, { sourcePath });
 expect(result.report?.passed, JSON.stringify(result.report?.layouts.filter(layout => layout.fallbacks.length || layout.axeViolations.length || layout.emptyZones.length || layout.missingZones.length))).toBe(true);
 const evidence = JSON.parse(await readFile(result.evidencePath!, 'utf8'));
 const pages = await Promise.all(evidence.previewPages.map((page: { path: string }) => readFile(join(directory, 'result', page.path), 'utf8')));
 expect(pages.some(html => html.includes('SYNTHETIC SAVED COPY PROBE'))).toBe(true);
 await writeFile(sourcePath, '{}');
 const failed = await writeCompiledDraftValidation(tablePath, join(directory, 'wrong-source'), f.table, { sourcePath });
 expect(failed.evidencePath).toBeNull();
 expect(await readFile(failed.reportPath, 'utf8')).toContain('compile_source_identity_refused');
});
