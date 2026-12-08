import { createHash } from 'node:crypto';
import { chmod, mkdtemp, readFile, realpath, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it } from 'vitest';
import { hashLayoutTable, PreviewIndexSchema, type LayoutTable } from 'aisles-core';

import draft from '$lib/testing/tables/kibble-draft-6.json';
import kettlewickDraft from '$lib/testing/tables/kettlewick-draft-2.json';
import openhourDraft from '$lib/testing/tables/openhour-draft-2.json';
import { previewArmFileName, writeCompiledDraftValidation, writePreviews, writeRenderedValidation } from '$lib/validation/command.js';
import { validateRendered } from '$lib/validation/rendered.js';
import { renderLayouts } from '$lib/validation/render-layouts.js';

// The snapshot must load the store's own fonts: the href the app shell links.
const appShell = new JSDOM(await readFile(join(process.cwd(), 'src/app.html'), 'utf8')).window.document;
const fontHref = appShell.querySelector('link[rel="stylesheet"][href^="https://fonts.googleapis.com/"]')?.getAttribute('href');

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
	const directory = await realpath(await mkdtemp(join(tmpdir(), 'aisles-rendered-validation-')));
	temporaryDirectories.push(directory);
	return directory;
}

async function writeTable(directory: string, table: LayoutTable): Promise<string> {
	const path = join(directory, 'draft.json');
	await writeFile(path, `${JSON.stringify(table, null, 2)}\n`, 'utf8');
	return path;
}

function sealed(table: LayoutTable): LayoutTable {
	const { contentHash, ...withoutHash } = table;
	return { ...table, contentHash: hashLayoutTable(withoutHash) };
}

function digest(bytes: Uint8Array): string {
	return createHash('sha256').update(bytes).digest('hex');
}

afterEach(async () => {
	await Promise.all(temporaryDirectories.splice(0).map((directory) =>
		rm(directory, { recursive: true, force: true })
	));
});

// Most tests here render and axe-scan the whole table, which is CPU-bound work that cannot be split per layout: the
// command validates, stamps and writes previews for the table as one unit. Measured 2026-09-30 on a 14-core Mac: 1.1-1.7 s
// each in the full suite at load average ~9 (no idle baseline was available), and 5.0-5.3 s, over Vitest's 5 s default,
// at load average ~30. The limit leaves room for that load without letting a hung test run for long.
const fullTableTimeoutMs = 20_000;

describe('rendered validation command', { timeout: fullTableTimeoutMs }, () => {
	it('writes self-contained previews for every passing layout', async () => {
		const directory = await temporaryDirectory();
		const tablePath = await writeTable(directory, draft as LayoutTable);
		const output = join(directory, 'output');

		const result = await writeRenderedValidation(tablePath, output);
		expect(result.report.passed).toBe(true);
		expect(JSON.parse(await readFile(join(output, 'rendered.json'), 'utf8')))
			.toMatchObject({ passed: true, unrenderable: [] });
		await expect(readFile(join(output, 'table.json'), 'utf8')).resolves.toContain('kibble-draft-6');

		const index = PreviewIndexSchema.parse(JSON.parse(await readFile(join(output, 'previews', 'index.json'), 'utf8')));
		expect(index).toMatchObject({
			clientId: draft.clientId,
			tableVersion: 'kibble-draft-6',
			contentHash: draft.contentHash,
			renderedAt: result.report.checkedAt
		});
		expect(index.pages).toHaveLength(result.report.renderedLayouts);
		await Promise.all(index.pages.map(async (page) => {
			const recorded = result.report.layouts.find((layout) =>
				layout.pageType === page.pageType && layout.state === page.state && layout.arm === page.arm
			)!;
			expect(Object.fromEntries(Object.entries(page.zones).map(([zoneId, zone]) => {
				const { anchor: _anchor, ...fact } = zone;
				return [zoneId, fact];
			}))).toEqual(recorded.zones);
			const path = join(output, 'previews', page.path);
			expect((await stat(path)).isFile()).toBe(true);
			const document = new JSDOM(await readFile(path, 'utf8')).window.document;
			expect(document.documentElement.lang).toBe('en');
			expect(document.documentElement.getAttribute('data-brand')).toBe('kibble');
			expect(document.title).toContain('Kibble & Co.');
			expect(document.querySelector('style')?.textContent).toContain('.kibble-reference');
			expect(document.querySelector('script')).toBeNull();
			expect(document.documentElement.outerHTML).not.toContain('src="/catalog');
			expect([...document.querySelectorAll('[href]')]
			.map((element) => element.getAttribute('href'))
			.filter((href) => href?.startsWith('http')))
			.toEqual([fontHref]);
		}));
	});

	it('records each rendered zone anchor and omits anchors for hidden zones', async () => {
		const directory = await temporaryDirectory();
		const tablePath = await writeTable(directory, draft as LayoutTable);
		const output = join(directory, 'output');

		await writeRenderedValidation(tablePath, output);
		const index = PreviewIndexSchema.parse(JSON.parse(await readFile(join(output, 'previews', 'index.json'), 'utf8')));

		await Promise.all(index.pages.map(async (page) => {
			const document = new JSDOM(await readFile(join(output, 'previews', page.path), 'utf8')).window.document;
			for (const [zoneId, zone] of Object.entries(page.zones)) {
				if (zone.shown === 'none') {
					expect(zone.anchor).toBeUndefined();
					continue;
				}
				expect(zone.anchor).toBe(`aisles-zone-${zoneId}`);
				expect(document.querySelectorAll(`#${zone.anchor}`)).toHaveLength(1);
			}
		}));
	});

	// Every Kibble page type is now rendered, so an unrenderable one is added by hand: a table the storefront cannot
	// render in full must fail, name the page type, and leave no stamped table behind.
	it('fails a table with a page type the storefront cannot render, and writes no stamped table', async () => {
		const directory = await temporaryDirectory();
		const table = structuredClone(draft) as LayoutTable;
		table.rows['gift-registry'] = structuredClone(table.rows.search!);
		const tablePath = await writeTable(directory, table);
		const output = join(directory, 'output');

		const result = await writeRenderedValidation(tablePath, output);
		expect(result.report.passed).toBe(false);
		expect(result.stampedTablePath).toBeNull();
		expect(JSON.parse(await readFile(join(output, 'rendered.json'), 'utf8')))
			.toMatchObject({ passed: false, unrenderable: ['gift-registry'] });
		await expect(readFile(join(output, 'table.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
		await expect(readdir(join(output, 'previews'))).rejects.toMatchObject({ code: 'ENOENT' });
	});

	it('writes the report and stamped table for a supported draft', async () => {
		const directory = await temporaryDirectory();
		const table = structuredClone(draft) as LayoutTable;
		const tablePath = await writeTable(directory, table);
		const output = join(directory, 'output');

		const result = await writeRenderedValidation(tablePath, output);
		const report = JSON.parse(await readFile(join(output, 'rendered.json'), 'utf8'));
		const stamped = JSON.parse(await readFile(join(output, 'table.json'), 'utf8'));
		expect(result.report.passed).toBe(true);
		expect(report.renderedLayouts).toBe(25);
		expect(stamped.validation.rendered).toEqual({
			passedAt: report.checkedAt,
			renderedLayouts: 25,
			reportRef: 'clients/kibble-and-co/reports/kibble-draft-6/rendered.json'
		});
	});

	it.each([
		['kettlewick', kettlewickDraft as LayoutTable, '.kw', 'Cook, gather, and keep a well-used home in view.'],
		['openhour', openhourDraft as LayoutTable, '.openhour', 'Keep the bar moving.']
	])('renders every table state and page with the selected %s presentation', async (brand, table, stylesheetMarker, homeHeading) => {
		const directory = await temporaryDirectory();
		const tablePath = await writeTable(directory, table);
		const output = join(directory, 'output');

		const result = await writeRenderedValidation(tablePath, output);
		expect(result.report.passed).toBe(true);
		const expectedLayouts = Object.entries(table.rows)
			.flatMap(([pageType, states]) => Object.keys(states).map((state) => `${pageType}:${state}`))
			.sort();
		expect([...new Set(result.report.layouts.map((layout) => `${layout.pageType}:${layout.state}`))].sort())
			.toEqual(expectedLayouts);

		const index = PreviewIndexSchema.parse(JSON.parse(await readFile(join(output, 'previews', 'index.json'), 'utf8')));
		const documents = await Promise.all(index.pages.map(async (page) =>
			new JSDOM(await readFile(join(output, 'previews', page.path), 'utf8')).window.document
		));
		expect(documents).toHaveLength(result.report.renderedLayouts);
		expect(documents.every((document) => document.querySelector('style')?.textContent?.includes(stylesheetMarker))).toBe(true);
		expect(documents.every((document) => document.documentElement.getAttribute('data-brand') === brand)).toBe(true);
		expect(documents.every((document) => document.querySelector('h1, h2')?.textContent?.trim())).toBe(true);
		expect(documents.some((document) => document.body.textContent?.includes(homeHeading))).toBe(true);
		for (const document of documents) {
			expect(document.documentElement.outerHTML).not.toMatch(/kibble-reference|kc-reference|Kibble &amp; Co\./);
		}
	});

	it('refuses to write previews for any failed report, even one whose table renders', async () => {
		const directory = await temporaryDirectory();
		const table = draft as LayoutTable;
		const passing = await validateRendered(table);
		// A render fallback or an accessibility violation fails the report without an unrenderable page type.
		const failed = { ...passing, passed: false, layouts: passing.layouts.map((layout, index) => index === 0 ? { ...layout, axeViolations: ['synthetic-violation'] } : layout) };
		await expect(writePreviews(table, directory, failed, failed.checkedAt)).rejects.toThrow('failed kibble rendered validation');
		await expect(readdir(join(directory, 'previews'))).rejects.toMatchObject({ code: 'ENOENT' });
	});

	it('gives distinct arms distinct path-safe file names', () => {
		const candidate = previewArmFileName('test:candidate');
		const defaultArm = previewArmFileName('test:default');
		expect(candidate).not.toBe(defaultArm);
		expect(candidate).toMatch(/^arm-[A-Za-z0-9_-]+$/);
		expect(defaultArm).toMatch(/^arm-[A-Za-z0-9_-]+$/);
	});
});

describe('completed immutable draft validation', { timeout: fullTableTimeoutMs }, () => {
	it('writes exact-hash evidence for the real renderer without changing the completed draft', async () => {
		const directory = await temporaryDirectory();
		const table = draft as LayoutTable;
		expect(sealed(table).contentHash).toBe(table.contentHash);
		const tablePath = await writeTable(directory, table);
		const before = await readFile(tablePath);
		const output = join(directory, 'exact-render');

		const result = await writeCompiledDraftValidation(tablePath, output, {
			clientId: table.clientId,
			tableVersion: table.tableVersion,
			contentHash: table.contentHash
		});

		expect(result.report?.passed).toBe(true);
		expect(result.evidencePath).toBe(join(output, 'evidence.json'));
		expect(await readFile(tablePath)).toEqual(before);
		const originalTable = JSON.parse(before.toString('utf8'));
		expect(JSON.parse((await readFile(tablePath)).toString('utf8'))).toEqual(originalTable);
		expect(originalTable.validation.rendered).toBeNull();
		await expect(readFile(join(output, 'table.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

		const evidence = JSON.parse(await readFile(result.evidencePath!, 'utf8'));
		expect(evidence).toMatchObject({
			schemaVersion: 1,
			complete: true,
			source: { clientId: table.clientId, tableVersion: table.tableVersion, contentHash: table.contentHash, sha256: digest(before) }
		});
		const report = await readFile(join(output, evidence.report.path));
		const index = await readFile(join(output, evidence.index.path));
		expect(digest(report)).toBe(evidence.report.sha256);
		expect(digest(index)).toBe(evidence.index.sha256);
		expect(evidence.previewPages).toHaveLength(result.report!.renderedLayouts);
		await Promise.all(evidence.previewPages.map(async (page: { path: string; sha256: string }) => {
			expect(digest(await readFile(join(output, page.path)))).toBe(page.sha256);
		}));
		const savedPreview = await readFile(join(output, evidence.previewPages[0]!.path), 'utf8');
		expect(savedPreview).toContain('data:font/woff2;base64,');
		expect(savedPreview).toContain('SIL OPEN FONT LICENSE');
		expect(savedPreview).not.toMatch(/(?:@import|fonts\.googleapis\.com|fonts\.gstatic\.com|(?:src|href)=['"]https?:)/);
	});

	it('checks and saves the same single render set when a renderer changes each call', async () => {
		const directory = await temporaryDirectory();
		const table = draft as LayoutTable;
		const output = join(directory, 'single-render');
		let renders = 0;
		const result = await writeCompiledDraftValidation(await writeTable(directory, table), output, table, {
			renderLayouts(input) {
				renders += 1;
				const set = renderLayouts(input);
				set.layouts[0] = { ...set.layouts[0]!, html: `${set.layouts[0]!.html}<span data-render-call="${renders}"></span>` };
				return set;
			}
		});
		expect(result.report?.passed).toBe(true);
		expect(renders).toBe(1);
		const evidence = JSON.parse(await readFile(result.evidencePath!, 'utf8')) as { previewPages: Array<{ path: string }> };
		expect(await readFile(join(output, evidence.previewPages[0]!.path), 'utf8')).toContain('data-render-call="1"');
	});

	it('does not complete when axe finds a real violation in the rendered HTML', async () => {
		const directory = await temporaryDirectory();
		const table = draft as LayoutTable;
		const output = join(directory, 'axe-failure');
		const result = await writeCompiledDraftValidation(await writeTable(directory, table), output, table, {
			renderLayouts(input) {
				const set = renderLayouts(input);
				set.layouts[0] = { ...set.layouts[0]!, html: `${set.layouts[0]!.html}<img src="data:image/svg+xml;base64,PHN2Zy8+">` };
				return set;
			}
		});
		expect(result.report).toMatchObject({ passed: false });
		expect(result.report?.layouts[0]?.axeViolations).toContain('image-alt');
		expect(result.evidencePath).toBeNull();
		await expect(readdir(join(output, 'previews'))).rejects.toMatchObject({ code: 'ENOENT' });
	});

	it('rejects external image resources even when rendered accessibility checks pass', async () => {
		const directory = await temporaryDirectory();
		const table = draft as LayoutTable;
		const output = join(directory, 'external-image');
		const result = await writeCompiledDraftValidation(await writeTable(directory, table), output, table, {
			renderLayouts(input) {
				const set = renderLayouts(input);
				set.layouts[0]!.html = set.layouts[0]!.html.replace('</main>', '<img src="//example.invalid/test.svg" alt="Synthetic test artwork"></main>');
				return set;
			}
		});
		expect(result.evidencePath).toBeNull();
		expect(JSON.parse(await readFile(result.reportPath, 'utf8')).failure).toContain('external resource');
		await expect(readdir(join(output, 'previews'))).rejects.toMatchObject({ code: 'ENOENT' });
	});

	it.each([
		['style import', '<style>@import url(//example.invalid/preview.css);</style>'],
		['style URL', '<style>main { background-image: url(//example.invalid/test.svg); }</style>'],
		['style attribute', '<span style="background-image:url(//example.invalid/test.svg)"></span>']
	])('rejects external CSS in rendered HTML: %s', async (_label, markup) => {
		const directory = await temporaryDirectory();
		const table = draft as LayoutTable;
		const output = join(directory, 'external-rendered-css');
		const result = await writeCompiledDraftValidation(await writeTable(directory, table), output, table, {
			renderLayouts(input) {
				const set = renderLayouts(input);
				set.layouts[0]!.html = set.layouts[0]!.html.replace('</main>', `${markup}</main>`);
				return set;
			}
		});
		expect(result.evidencePath).toBeNull();
		expect(JSON.parse(await readFile(result.reportPath, 'utf8')).failure).toContain('external import or resource');
		await expect(readdir(join(output, 'previews'))).rejects.toMatchObject({ code: 'ENOENT' });
		await expect(readFile(join(output, 'evidence.json'))).rejects.toMatchObject({ code: 'ENOENT' });
	});

	it.each([
		['Kettlewick', kettlewickDraft as LayoutTable],
		['Openhour', openhourDraft as LayoutTable]
	])('embeds all load-bearing font, stylesheet, and image resources for %s', async (_brand, table) => {
		const directory = await temporaryDirectory();
		const output = join(directory, 'offline-preview');
		const result = await writeCompiledDraftValidation(await writeTable(directory, table), output, table);
		expect(result.report?.passed).toBe(true);
		const evidence = JSON.parse(await readFile(result.evidencePath!, 'utf8')) as { previewPages: Array<{ path: string }> };
		const page = await readFile(join(output, evidence.previewPages[0]!.path), 'utf8');
		expect(page).toContain('data:font/woff2;base64,');
		expect(page).not.toMatch(/(?:@import|fonts\.googleapis\.com|fonts\.gstatic\.com|url\(\s*['"]?https?:)/);
		const document = new JSDOM(page).window.document;
		for (const resource of document.querySelectorAll('link[rel="stylesheet"], img, source')) {
			const value = resource.getAttribute('href') ?? resource.getAttribute('src');
			expect(value).not.toMatch(/^https?:/);
		}
	});

	it.each([
		['wrong expected identity', (table: LayoutTable) => table, (table: LayoutTable) => ({ ...table, tableVersion: 'other-version' })],
		['tampered payload', (table: LayoutTable) => ({ ...table, rows: { ...table.rows, home: { ...table.rows.home, deciding: { ...table.rows.home!.deciding!, zones: { ...table.rows.home!.deciding!.zones, 'routine-entry': { ...table.rows.home!.deciding!.zones['routine-entry']!, reason: 'tampered' } } } } } }), (table: LayoutTable) => table],
	])('fails closed for %s without previews or a completion marker', async (_label, change, expected) => {
		const directory = await temporaryDirectory();
		const table = change(structuredClone(draft) as LayoutTable);
		const tablePath = await writeTable(directory, table);
		const output = join(directory, 'failed');
		const result = await writeCompiledDraftValidation(tablePath, output, expected(draft as LayoutTable));

		expect(result.report).toBeNull();
		expect(result.evidencePath).toBeNull();
		expect(JSON.parse(await readFile(result.reportPath, 'utf8'))).toMatchObject({ passed: false });
		await expect(readdir(join(output, 'previews'))).rejects.toMatchObject({ code: 'ENOENT' });
		await expect(readFile(join(output, 'evidence.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
	});

	it('refuses a validly rehashed changed draft when the independently recorded completion hash is original', async () => {
		const directory = await temporaryDirectory();
		const changed = structuredClone(draft) as LayoutTable;
		changed.builtFrom.configVersion = 'changed-after-completion';
		const rehashed = sealed(changed);
		expect(rehashed.contentHash).not.toBe((draft as LayoutTable).contentHash);
		const output = join(directory, 'stale-completion-hash');
		const result = await writeCompiledDraftValidation(
			await writeTable(directory, rehashed),
			output,
			draft as LayoutTable
		);
		expect(result.report).toBeNull();
		expect(JSON.parse(await readFile(result.reportPath, 'utf8')).failure).toContain('expected immutable completion');
		expect(result.evidencePath).toBeNull();
	});

	it('rejects unknown fields before rendering even if a caller provides a matching identity', async () => {
		const directory = await temporaryDirectory();
		const table = { ...(draft as LayoutTable), unexpected: 'nope' };
		const tablePath = join(directory, 'draft.json');
		await writeFile(tablePath, `${JSON.stringify(table, null, 2)}\n`, 'utf8');
		const output = join(directory, 'unknown-field');
		const result = await writeCompiledDraftValidation(tablePath, output, draft as LayoutTable);
		expect(result.report).toBeNull();
		expect(JSON.parse(await readFile(result.reportPath, 'utf8')).failure).toContain('schema-normalized');
		await expect(readFile(join(output, 'evidence.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
	});

	it('keeps failed render fallbacks out of the exact-draft bundle', async () => {
		const directory = await temporaryDirectory();
		const table = structuredClone(draft) as LayoutTable;
		const zone = table.rows.home!.deciding!.zones['routine-entry']!;
		zone.show = 'missing-candidate';
		const sealedTable = sealed(table);
		const tablePath = await writeTable(directory, sealedTable);
		const output = join(directory, 'fallback');
		const result = await writeCompiledDraftValidation(tablePath, output, sealedTable);
		expect(result.report?.passed).toBe(false);
		expect(result.evidencePath).toBeNull();
		await expect(readdir(join(output, 'previews'))).rejects.toMatchObject({ code: 'ENOENT' });
	});

	it('keeps an unrenderable page type out of the exact-draft bundle', async () => {
		const directory = await temporaryDirectory();
		const table = structuredClone(draft) as LayoutTable;
		table.rows['gift-registry'] = structuredClone(table.rows.search!);
		const sealedTable = sealed(table);
		const tablePath = await writeTable(directory, sealedTable);
		const output = join(directory, 'unrenderable');
		const result = await writeCompiledDraftValidation(tablePath, output, sealedTable);
		expect(result.report).toMatchObject({ passed: false, unrenderable: ['gift-registry'] });
		expect(result.evidencePath).toBeNull();
		await expect(readdir(join(output, 'previews'))).rejects.toMatchObject({ code: 'ENOENT' });
	});

	it('refuses stale and symlinked output locations before it can write success evidence', async () => {
		const directory = await temporaryDirectory();
		const tablePath = await writeTable(directory, draft as LayoutTable);
		const stale = join(directory, 'stale');
		await writeFile(stale, 'old bundle', 'utf8');
		await expect(writeCompiledDraftValidation(tablePath, stale, draft as LayoutTable)).rejects.toThrow('already exists');

		const target = join(directory, 'symlink-target');
		await writeFile(target, 'outside', 'utf8');
		const linked = join(directory, 'linked-output');
		await symlink(target, linked);
		await expect(writeCompiledDraftValidation(tablePath, linked, draft as LayoutTable)).rejects.toThrow('already exists');
		await expect(readFile(join(directory, 'evidence.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
	});

	it('leaves no completion marker when writing the bundle is interrupted', async () => {
		const directory = await temporaryDirectory();
		const tablePath = await writeTable(directory, draft as LayoutTable);
		const output = join(directory, 'interrupted');
		const writing = writeCompiledDraftValidation(tablePath, output, draft as LayoutTable);
		for (let attempt = 0; attempt < 20; attempt += 1) {
			try {
				await stat(output);
				break;
			} catch {
				await new Promise((resolve) => setTimeout(resolve, 5));
			}
		}
		await chmod(output, 0o500);
		try {
			await expect(writing).rejects.toThrow();
		} finally {
			await chmod(output, 0o700);
		}
		await expect(readFile(join(output, 'evidence.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
	});

	it('rejects traversal and input-overlap paths before it writes an output bundle', async () => {
		const directory = await temporaryDirectory();
		const tablePath = await writeTable(directory, draft as LayoutTable);
		await expect(writeCompiledDraftValidation(
			`${directory}/nested/../draft.json`,
			join(directory, 'traversal'),
			draft as LayoutTable
		)).rejects.toThrow('path traversal');
		await expect(writeCompiledDraftValidation(
			tablePath,
			`${tablePath}/output`,
			draft as LayoutTable
		)).rejects.toThrow('must not overlap');
	});
});
