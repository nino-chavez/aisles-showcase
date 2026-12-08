import { verifyCompileSource, COMPILE_SOURCE_MAX_BYTES, type CompileSourceSnapshot } from 'aisles-core/compile-jobs';
import { JSDOM } from 'jsdom';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
	exactRenderedPagePath,
	ExactPreviewIndexSchema,
	ExactRenderedEvidenceManifestSchema,
	ExactRenderedReportSchema,
	hashLayoutTable,
	LayoutTableSchema,
	PreviewIndexSchema,
	previewPrefix,
	type ExactRenderedCoverageTuple,
	type PublicationSourceIdentity,
	type LayoutTable,
	type PreviewIndex
} from 'aisles-core';

import {
	stampRendered,
	validateRendered,
	type RenderedValidationReport
} from '$lib/validation/rendered.js';
import { getBrandPresentation } from '$lib/brands/registry.js';
import { resolveTableBrand } from '$lib/brands/registry.server.js';
import type { Brand } from '$lib/brands/types.js';
import { renderExactLayouts, renderLayouts, type ExactRenderedLayout, type RenderedLayout, type RenderSet } from '$lib/validation/render-layouts.js';

export type RenderedValidationOutput = {
	report: RenderedValidationReport;
	reportPath: string;
	stampedTablePath: string | null;
};

export type CompiledDraftIdentity = Pick<LayoutTable, 'clientId' | 'tableVersion' | 'contentHash'>;

export type CompiledDraftEvidence = {
	schemaVersion: 1;
	complete: true;
	kind: 'compiled-draft-render-validation';
	checkedAt: string;
	source: CompiledDraftIdentity & { sha256: string };
	report: { path: 'rendered.json'; sha256: string };
	index: { path: string; sha256: string };
	previewPages: Array<{ path: string; sha256: string }>;
	limitations: string[];
};

export type CompiledDraftValidationOutput = {
	report: RenderedValidationReport | null;
	reportPath: string;
	evidencePath: string | null;
};

export type ExactCompiledDraftIdentity = CompiledDraftIdentity & { compileJobId: string };

export type ExactCompiledDraftValidationOutput = CompiledDraftValidationOutput & {
	rawSourceSha256: string | null;
};

const appShellPath = fileURLToPath(new URL('../../app.html', import.meta.url));
const catalogDirectories = ['catalog', 'openhour-catalog'] as const;
const require = createRequire(import.meta.url);

type PreviewOptions = {
	renderSet?: RenderSet;
	selfContained?: boolean;
	beforeWrite?: () => Promise<void>;
};

export type CompiledDraftValidationHooks = {
	/** Required by saved-source service mode; reference-only callers remain explicitly separate. */
	sourcePath?: string;
	/** Test seam for a deterministic post-claim replacement and a changing renderer. */
	afterClaim?: (outputDirectory: string) => Promise<void>;
	renderLayouts?: typeof renderLayouts;
};

/** The store's own font stylesheet, read from the app shell so a snapshot cannot drift from the store's type. */
export async function storeFontLink(): Promise<string> {
	const link = (await readFile(appShellPath, 'utf8')).match(/<link href="https:\/\/fonts\.googleapis\.com\/css2\?[^"]+" rel="stylesheet" \/>/)?.[0];
	if (link === undefined) throw new Error('src/app.html has no Google Fonts stylesheet link');
	return link;
}

function escapeHtml(value: string): string {
	return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

/**
 * Base64URL is injective and uses only PreviewIndexSchema-safe filename characters.
 * In particular, `test:candidate` becomes `arm-dGVzdDpjYW5kaWRhdGU`, avoiding ':' as a path name.
 */
export function previewArmFileName(arm: string): string {
	return `arm-${Buffer.from(arm, 'utf8').toString('base64url')}`;
}

function stylesheetPath(brand: Brand): string {
	const presentation = getBrandPresentation(brand.id);
	if (presentation === undefined) throw new Error(`Cannot write previews for unregistered brand ${brand.id}`);
	return fileURLToPath(new URL(`../brands/${brand.id}/components/${presentation.stylesheet}`, import.meta.url));
}

async function catalogDataUris(): Promise<Map<string, string>> {
	const svgs = await Promise.all(catalogDirectories.flatMap(async (directory) => {
		const catalogDirectory = fileURLToPath(new URL(`../../../static/${directory}/`, import.meta.url));
		const entries = await readdir(catalogDirectory);
		return Promise.all(entries.filter((entry) => entry.endsWith('.svg')).map(async (entry) => [
			`/${directory}/${entry}`,
			`data:image/svg+xml;base64,${(await readFile(join(catalogDirectory, entry))).toString('base64')}`
		] as const));
	}));
	const images = svgs.flat();
	const map = new Map(images);
	return map;
}

function inlineCatalogImages(html: string, images: Map<string, string>): string {
	return html.replace(/src=(['"])(\/(?:catalog|openhour-catalog)\/[^'"/]+\.svg)\1/g, (source, quote: string, imagePath: string) => {
		const dataUri = images.get(imagePath);
		if (dataUri === undefined) throw new Error(`preview references missing catalog image ${imagePath}`);
		return `src=${quote}${dataUri}${quote}`;
	});
}

const embeddedFontSources = [
	{ packageName: '@fontsource-variable/dm-sans', stylesheet: 'opsz.css', names: [['DM Sans Variable', 'DM Sans']] },
	{ packageName: '@fontsource-variable/fraunces', stylesheet: 'opsz.css', names: [['Fraunces Variable', 'Fraunces']] },
	{ packageName: '@fontsource-variable/newsreader', stylesheet: 'opsz.css', names: [['Newsreader Variable', 'Newsreader']] },
	{ packageName: '@fontsource/dm-mono', stylesheet: '400.css', names: [] },
	{ packageName: '@fontsource/dm-mono', stylesheet: '500.css', names: [] }
] as const;

async function embeddedPreviewFonts(): Promise<string> {
	const css = await Promise.all(embeddedFontSources.map(async ({ packageName, stylesheet, names }) => {
		const cssPath = require.resolve(`${packageName}/${stylesheet}`);
		const packageDirectory = dirname(cssPath);
		let source = await readFile(cssPath, 'utf8');
		for (const [from, to] of names) source = source.replaceAll(`'${from}'`, `'${to}'`);
		source = source.replace(/,\s*url\(\.\/files\/[^)'\s]+\.woff\) format\('woff'\)/g, '');
		source = await replaceAsync(source, /url\(\.\/files\/([^)'\s]+\.woff2)\) format\('woff2(?:-variations)?'\)/g, async (_match, fileName: string) => {
			const bytes = await readFile(join(packageDirectory, 'files', fileName));
			return `url(data:font/woff2;base64,${bytes.toString('base64')}) format('woff2')`;
		});
		if (/url\(\s*(?!data:)|@import/i.test(source)) throw new Error(`could not fully embed ${packageName}/${stylesheet}`);
		const license = await readFile(join(packageDirectory, 'LICENSE'), 'utf8');
		return `/* ${packageName}\n${license.replaceAll('*/', '* /')} */\n${source}`;
	}));
	return css.join('\n');
}

async function replaceAsync(source: string, pattern: RegExp, replacement: (...match: any[]) => Promise<string>): Promise<string> {
	const matches = [...source.matchAll(pattern)];
	const values = await Promise.all(matches.map((match) => replacement(...match)));
	let position = 0;
	return source.replace(pattern, () => values[position++]!);
}

function assertEmbeddedCssResources(stylesheet: string): void {
	const resources = [...stylesheet.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)].map((match) => match[2]!.trim());
	if (/@import/i.test(stylesheet) || resources.some((url) => !url.startsWith('data:') && !url.startsWith('#'))) {
		throw new Error('preview stylesheet has an unknown external import or resource');
	}
}

function selfContainedStylesheet(stylesheet: string): string {
	const knownImport = "@import url('https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&family=Newsreader:opsz,wght@6..72,400;6..72,500;6..72,600&display=swap');";
	const embedded = stylesheet.replace(knownImport, '');
	assertEmbeddedCssResources(embedded);
	return embedded;
}

function assertEmbeddedPageResources(html: string): void {
	const dom = new JSDOM(html);
	try {
		const document = dom.window.document;
		if (document.querySelector('script, link[rel="stylesheet"], [srcset]')) {
			throw new Error('preview contains an unsupported external resource reference');
		}
		for (const element of document.querySelectorAll('[src]')) {
			if (!element.getAttribute('src')?.startsWith('data:')) {
				throw new Error('preview contains an external resource');
			}
		}
		for (const element of document.querySelectorAll('style')) {
			assertEmbeddedCssResources(element.textContent ?? '');
		}
		for (const element of document.querySelectorAll('[style]')) {
			assertEmbeddedCssResources(element.getAttribute('style') ?? '');
		}
	} finally {
		dom.window.close();
	}
}

function pageDocument(
	layout: RenderedLayout,
	brand: Brand,
	stylesheet: string,
	images: Map<string, string>,
	fonts: string,
	embeddedFonts: boolean
): string {
	const title = brand.id === 'kibble'
		? `${layout.pageType} preview for Kibble & Co. shopper`
		: `${layout.pageType} preview for ${brand.id} shopper`;
	const styles = `<style>${embeddedFonts ? fonts : ''}${stylesheet}</style>`;
	return `<!doctype html><html lang="en" data-brand="${escapeHtml(brand.id)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>${embeddedFonts ? styles : `${fonts}${styles}`}</head><body>${inlineCatalogImages(layout.html, images)}</body></html>\n`;
}

function indexPage(
	layout: RenderedLayout,
	zones: PreviewIndex['pages'][number]['zones'],
	html: string
): PreviewIndex['pages'][number] {
	const anchoredZones = Object.fromEntries(Object.entries(zones).map(([zoneId, zone]) => {
		const anchor = `aisles-zone-${zoneId}`;
		return [zoneId, html.includes(`id=\"${anchor}\"`) ? { ...zone, anchor } : zone];
	}));
	return {
		pageType: layout.pageType,
		state: layout.state,
		arm: layout.arm,
		path: `pages/${layout.pageType}/${layout.state}/${previewArmFileName(layout.arm)}.html`,
		zones: anchoredZones
	};
}

// Previews are the pages a passing validation checked (04, "Preview artifacts"), so a failed report never writes them,
// whatever made it fail: an unrenderable page type, a render fallback or an accessibility violation.
export async function writePreviews(
	table: LayoutTable,
	outputDirectory: string,
	report: RenderedValidationReport,
	renderedAt: string,
	options: PreviewOptions = {}
): Promise<void> {
	const brand = resolveTableBrand(table);
	if (brand === undefined) throw new Error(`Cannot write previews for unknown brand (client ${table.clientId}, manifest ${table.builtFrom.manifestVersion})`);
	if (!report.passed) throw new Error(`Cannot write previews for failed ${brand.id} rendered validation`);
	const renderSet = options.renderSet ?? renderLayouts(table);
	if (renderSet.unrenderable.length > 0) throw new Error(`Cannot write previews for unrenderable ${brand.id} table`);
	if (renderSet.layouts.length !== report.layouts.length || renderSet.layouts.some((layout, index) => {
		const checked = report.layouts[index]!;
		return layout.pageType !== checked.pageType || layout.state !== checked.state || layout.arm !== checked.arm;
	})) throw new Error(`preview layouts do not match the ${brand.id} rendered validation report`);
	const prefixParts = previewPrefix(table.clientId, table.tableVersion).split('/').filter(Boolean);
	const previewsDirectory = join(outputDirectory, prefixParts.at(-2)!);
	const index = PreviewIndexSchema.parse({
		clientId: table.clientId,
		tableVersion: table.tableVersion,
		contentHash: table.contentHash,
		renderedAt,
		pages: renderSet.layouts.map((layout, index) => indexPage(layout, report.layouts[index]!.zones, layout.html))
	});
	const stylesheet = options.selfContained
		? selfContainedStylesheet(await readFile(stylesheetPath(brand), 'utf8'))
		: await readFile(stylesheetPath(brand), 'utf8');
	const images = await catalogDataUris();
	const fonts = options.selfContained ? await embeddedPreviewFonts() : await storeFontLink();
	for (const [position, page] of index.pages.entries()) {
		const pagePath = join(previewsDirectory, page.path);
		await options.beforeWrite?.();
		await mkdir(dirname(pagePath), { recursive: true });
		const document = pageDocument(renderSet.layouts[position]!, brand, stylesheet, images, fonts, options.selfContained === true);
		if (options.selfContained) assertEmbeddedPageResources(document);
		await writeFile(pagePath, document, 'utf8');
	}
	await options.beforeWrite?.();
	await writeFile(join(previewsDirectory, 'index.json'), `${JSON.stringify(index, null, 2)}\n`, 'utf8');
}

export async function writeRenderedValidation(
	tablePath: string,
	outputDirectory: string
): Promise<RenderedValidationOutput> {
	const table = LayoutTableSchema.parse(JSON.parse(await readFile(tablePath, 'utf8')));
	const report = await validateRendered(table);
	await mkdir(outputDirectory, { recursive: true });

	const reportPath = join(outputDirectory, 'rendered.json');
	await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

	if (!report.passed) return { report, reportPath, stampedTablePath: null };

	const stampedTablePath = join(outputDirectory, 'table.json');
	const stamped = stampRendered(table, report, report.checkedAt);
	await writeFile(stampedTablePath, `${JSON.stringify(stamped, null, 2)}\n`, 'utf8');
	await writePreviews(table, outputDirectory, report, stamped.validation.rendered!.passedAt);
	return { report, reportPath, stampedTablePath };
}

function sha256(bytes: Uint8Array | string): string {
	return createHash('sha256').update(bytes).digest('hex');
}

function assertNoTraversal(path: string, label: string): void {
	if (!path || path.split(/[\\/]/).includes('..')) throw new Error(`${label} must not contain path traversal`);
}

function assertExpectedIdentity(identity: CompiledDraftIdentity): void {
	if (!identity.clientId || !identity.tableVersion || !/^[0-9a-f]{64}$/.test(identity.contentHash)) {
		throw new Error('expected identity must include clientId, tableVersion, and a SHA-256 contentHash');
	}
}

function sameCanonicalContent(raw: Record<string, unknown>, parsed: LayoutTable): boolean {
	const { contentHash: rawContentHash, ...rawWithoutHash } = raw;
	const { contentHash: parsedContentHash, ...parsedWithoutHash } = parsed;
	// The pinned Core package does not export canonicalSerialize. Its exported table hasher is defined in terms of it,
	// so equal digests here prove the exact same normalized content without duplicating Core's serialization rules.
	return hashLayoutTable(rawWithoutHash as Omit<LayoutTable, 'contentHash'>)
		=== hashLayoutTable(parsedWithoutHash);
}

function recomputedContentHash(table: LayoutTable): string {
	const { contentHash, ...withoutHash } = table;
	return hashLayoutTable(withoutHash);
}

type OutputClaim = { path: string; handle: FileHandle; device: number; inode: number };
type OutputIdentityEvidence = { type: 'directory' | 'symbolic-link' | 'other' | 'unavailable'; symbolicLink: boolean | null; device: number | bigint | null; inode: number | bigint | null; errorCode?: string };

class OutputClaimError extends Error {
	readonly expected: OutputIdentityEvidence;
	readonly observed: OutputIdentityEvidence;

	constructor(readonly phase: string, claim: OutputClaim, observed: OutputIdentityEvidence) {
		const expected = { type: 'directory' as const, symbolicLink: false, device: claim.device, inode: claim.inode };
		const observation = observed.type === 'unavailable'
			? 'output directory identity could not be observed'
			: 'output directory identity changed after the exclusive claim';
		super(`${observation} at ${phase}; expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
		this.name = 'OutputClaimError';
		this.expected = expected;
		this.observed = observed;
	}
}

function outputIdentityEvidence(identity: Awaited<ReturnType<typeof lstat>>): OutputIdentityEvidence {
	return {
		type: identity.isSymbolicLink() ? 'symbolic-link' : identity.isDirectory() ? 'directory' : 'other',
		symbolicLink: identity.isSymbolicLink(),
		device: identity.dev,
		inode: identity.ino
	};
}

async function assertOutputClaim(claim: OutputClaim, phase: string): Promise<void> {
	try {
		const held = outputIdentityEvidence(await claim.handle.stat());
		if (held.type !== 'directory' || held.symbolicLink || held.device !== claim.device || held.inode !== claim.inode) {
			throw new OutputClaimError(phase, claim, held);
		}
		const observed = outputIdentityEvidence(await lstat(claim.path));
		if (observed.type !== 'directory' || observed.symbolicLink || observed.device !== held.device || observed.inode !== held.inode) {
			throw new OutputClaimError(phase, claim, observed);
		}
	} catch (error) {
		if (error instanceof OutputClaimError) throw error;
		throw new OutputClaimError(phase, claim, {
			type: 'unavailable', symbolicLink: null, device: null, inode: null,
			errorCode: (error as NodeJS.ErrnoException).code ?? 'UNKNOWN'
		});
	}
}

async function releaseOutputHandle(handle: FileHandle, failure?: unknown): Promise<void> {
	try {
		await handle.close();
	} catch (releaseFailure) {
		if (failure !== undefined) {
			throw new AggregateError([failure, releaseFailure], 'compiled-draft processing failed and output directory handle release failed');
		}
		throw releaseFailure;
	}
}

async function withOutputClaim<T>(tablePath: string, outputDirectory: string, operation: (claim: OutputClaim) => Promise<T>): Promise<T> {
	const claim = await createNewOutputDirectory(tablePath, outputDirectory);
	let failure: unknown;
	try {
		return await operation(claim);
	} catch (error) {
		failure = error;
		throw error;
	} finally {
		await releaseOutputHandle(claim.handle, failure);
	}
}

async function cleanupAfterFailure<T>(failure: unknown, cleanup: () => Promise<T>): Promise<T> {
	try {
		return await cleanup();
	} catch (cleanupFailure) {
		const code = (cleanupFailure as NodeJS.ErrnoException | null)?.code;
		const detail = cleanupFailure instanceof OutputClaimError ? cleanupFailure.message
			: cleanupFailure instanceof Error ? `${cleanupFailure.name}${typeof code === 'string' ? ` (${code})` : ''}` : 'unknown cleanup failure';
		const cleanup = cleanupFailure instanceof OutputClaimError
			? 'output cleanup could not confirm exclusive ownership' : 'output cleanup failed';
		throw new AggregateError([failure, cleanupFailure], `compiled-draft processing failed and ${cleanup}: ${detail}`);
	}
}

async function createNewOutputDirectory(tablePath: string, outputDirectory: string): Promise<OutputClaim> {
	assertNoTraversal(tablePath, 'table path');
	assertNoTraversal(outputDirectory, 'output path');
	const input = await realpath(tablePath);
	const output = resolve(outputDirectory);
	if (input === output || input.startsWith(`${output}${sep}`) || output.startsWith(`${input}${sep}`)) {
		throw new Error('output directory must not overlap the input table');
	}
	// Require an existing canonical parent. This also rejects aliases in any ancestor,
	// rather than inspecting only the new directory's final path component.
	const parent = dirname(output);
	if (await realpath(parent) !== parent) {
		throw new Error('output parent must use its real path, without symbolic links');
	}
	try {
		// A non-recursive mkdir is the exclusive claim: exactly one competing run can win.
		await mkdir(output);
	} catch (error: unknown) {
		if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
			throw new Error('output directory already exists; refuse to mix this run with stale evidence');
		}
		throw error;
	}
	let handle: FileHandle | undefined;
	try {
		handle = await open(output, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
		const identity = await handle.stat();
		if (!identity.isDirectory()) throw new Error('new output path is not a directory');
		const claim = { path: output, handle, device: identity.dev, inode: identity.ino };
		await assertOutputClaim(claim, 'claim:after-open');
		return claim;
	} catch (error) {
		if (handle !== undefined) await releaseOutputHandle(handle, error);
		throw error;
	}
}

async function writeFailedCompiledDraftReport(
	claim: OutputClaim,
	expectedIdentity: CompiledDraftIdentity,
	failure: unknown,
	phase = 'failure-report:before-write'
): Promise<string> {
	await assertOutputClaim(claim, phase);
	const reportPath = join(claim.path, 'rendered.json');
	await writeFile(reportPath, `${JSON.stringify({
		schemaVersion: 1,
		passed: false,
		checkedAt: new Date().toISOString(),
		expectedIdentity,
		failure: failure instanceof Error ? failure.message : 'compiled draft validation failed'
	}, null, 2)}\n`, 'utf8');
	return reportPath;
}

function relativeArtifactPath(outputDirectory: string, artifactPath: string): string {
	const artifact = relative(outputDirectory, artifactPath);
	if (!artifact || isAbsolute(artifact) || artifact.split(sep).includes('..')) throw new Error('artifact path escaped its output directory');
	return artifact.split(sep).join('/');
}

async function evidenceFor(
	claim: OutputClaim,
	tableBytes: Buffer,
	table: LayoutTable,
	report: RenderedValidationReport
): Promise<CompiledDraftEvidence> {
	await assertOutputClaim(claim, 'evidence:before-read');
	const outputDirectory = claim.path;
	const reportPath = join(outputDirectory, 'rendered.json');
	const prefixParts = previewPrefix(table.clientId, table.tableVersion).split('/').filter(Boolean);
	const previewsDirectory = join(outputDirectory, prefixParts.at(-2)!);
	const indexPath = join(previewsDirectory, 'index.json');
	const [reportBytes, indexBytes] = await Promise.all([readFile(reportPath), readFile(indexPath)]);
	const savedReport = JSON.parse(reportBytes.toString('utf8')) as RenderedValidationReport;
	const index = PreviewIndexSchema.parse(JSON.parse(indexBytes.toString('utf8')));
	if (!savedReport.passed || savedReport.contentHash !== table.contentHash || savedReport.tableVersion !== table.tableVersion) {
		throw new Error('saved rendered report does not match the source table');
	}
	if (index.clientId !== table.clientId || index.tableVersion !== table.tableVersion || index.contentHash !== table.contentHash) {
		throw new Error('saved preview index does not match the source table');
	}
	const reportLayouts = new Set(report.layouts.map((layout) => `${layout.pageType}\u0000${layout.state}\u0000${layout.arm}`));
	const indexLayouts = new Set(index.pages.map((page) => `${page.pageType}\u0000${page.state}\u0000${page.arm}`));
	if (reportLayouts.size !== report.layouts.length || indexLayouts.size !== index.pages.length
		|| reportLayouts.size !== indexLayouts.size || [...reportLayouts].some((layout) => !indexLayouts.has(layout))) {
		throw new Error('preview index does not cover the rendered layouts exactly');
	}
	const previewPages = await Promise.all(index.pages.map(async (page) => {
		const pagePath = join(previewsDirectory, page.path);
		const pageBytes = await readFile(pagePath);
		return { path: relativeArtifactPath(outputDirectory, pagePath), sha256: sha256(pageBytes) };
	}));
	return {
		schemaVersion: 1,
		complete: true,
		kind: 'compiled-draft-render-validation',
		checkedAt: report.checkedAt,
		source: { clientId: table.clientId, tableVersion: table.tableVersion, contentHash: table.contentHash, sha256: sha256(tableBytes) },
		report: { path: 'rendered.json', sha256: sha256(reportBytes) },
		index: { path: relativeArtifactPath(outputDirectory, indexPath), sha256: sha256(indexBytes) },
		previewPages,
		limitations: [...report.limitations]
	};
}

/**
 * Validates an immutable completed draft without mutating its validation or review fields.
 * evidence.json is written last and is the local completion marker for this output directory.
 */
export async function writeCompiledDraftValidation(
	tablePath: string,
	outputDirectory: string,
	expectedIdentity: CompiledDraftIdentity,
	hooks: CompiledDraftValidationHooks = {}
): Promise<CompiledDraftValidationOutput> {
	assertExpectedIdentity(expectedIdentity);
	return withOutputClaim(tablePath, outputDirectory, async (claim) => {
		const output = claim.path;
		await hooks.afterClaim?.(output);
		await assertOutputClaim(claim, 'post-claim:before-input-read');
		let tableBytes: Buffer;
		let table: LayoutTable;
		try {
			tableBytes = await readFile(tablePath);
			const raw = JSON.parse(tableBytes.toString('utf8')) as Record<string, unknown>;
			table = LayoutTableSchema.parse(raw);
			if (!sameCanonicalContent(raw, table)) throw new Error('raw table differs from its schema-normalized representation');
			if (recomputedContentHash(table) !== table.contentHash) throw new Error('table contentHash does not match its canonical content');
			if (table.clientId !== expectedIdentity.clientId || table.tableVersion !== expectedIdentity.tableVersion || table.contentHash !== expectedIdentity.contentHash) {
				throw new Error('table identity does not match the expected immutable completion');
			}
		} catch (error) {
			const reportPath = await writeFailedCompiledDraftReport(claim, expectedIdentity, error);
			return { report: null, reportPath, evidencePath: null };
		}

	let report: RenderedValidationReport;
	try {
		let source: CompileSourceSnapshot | undefined;
		if (hooks.sourcePath !== undefined) {
			const info = await lstat(hooks.sourcePath);
			if (!info.isFile() || info.isSymbolicLink() || info.size > COMPILE_SOURCE_MAX_BYTES) throw new Error('invalid_compile_source_file');
			source = await verifyCompileSource(await readFile(hooks.sourcePath), table) ?? undefined;
			if (!source) throw new Error('compile_source_identity_refused');
		}
		const renderSet = (hooks.renderLayouts ?? renderLayouts)(table, source);
		report = await validateRendered(table, renderSet);
		if (!source) report.limitations.push('Registered reference inputs only; this result does not prove saved compilation copy or configuration.');
		const reportPath = join(output, 'rendered.json');
		await assertOutputClaim(claim, 'before-rendered-report');
		await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
		if (!report.passed) return { report, reportPath, evidencePath: null };
		await writePreviews(table, output, report, report.checkedAt, {
			renderSet,
			selfContained: true,
			beforeWrite: () => assertOutputClaim(claim, 'before-preview-write')
		});
		const evidence = await evidenceFor(claim, tableBytes, table, report);
		const evidencePath = join(output, 'evidence.json');
		const pendingEvidencePath = join(output, 'evidence.pending.json');
		await assertOutputClaim(claim, 'before-evidence-pending');
		await writeFile(pendingEvidencePath, `${JSON.stringify(evidence, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
		await assertOutputClaim(claim, 'before-evidence-publish');
		await rename(pendingEvidencePath, evidencePath);
		return { report, reportPath, evidencePath };
	} catch (error) {
		return cleanupAfterFailure(error, async () => {
			// Remove markers before replacing any artifact. A write may have reached disk before failing.
			await assertOutputClaim(claim, 'catch-cleanup:before-evidence-removal');
			await rm(join(output, 'evidence.json'), { force: true });
			await assertOutputClaim(claim, 'catch-cleanup:before-pending-evidence-removal');
			await rm(join(output, 'evidence.pending.json'), { force: true });
			await assertOutputClaim(claim, 'catch-cleanup:before-preview-removal');
			await rm(join(output, 'previews'), { recursive: true, force: true });
			const reportPath = await writeFailedCompiledDraftReport(claim, expectedIdentity, error, 'catch-cleanup:before-failure-report');
			return { report: null, reportPath, evidencePath: null };
		});
		}
	});
}

function exactSourceIdentity(identity: ExactCompiledDraftIdentity, sourceDigest: string, rawSourceSha256: string): PublicationSourceIdentity {
	return {
		clientId: identity.clientId,
		compileJobId: identity.compileJobId,
		tableVersion: identity.tableVersion,
		contentHash: identity.contentHash,
		sourceDigest,
		artifactKey: `clients/${identity.clientId}/drafts/${identity.tableVersion}.json`,
		rawSourceSha256
	};
}

function exactIndexZones(layout: ExactRenderedLayout, html: string): Record<string, { shown: string; copy: Record<string, string>; isDefault: boolean; anchor?: string }> {
	return Object.fromEntries(Object.entries(layout.zones).map(([zoneId, zone]) => {
		const anchor = `aisles-zone-${zoneId}`;
		return [zoneId, {
			shown: zone.shown,
			copy: zone.copy,
			isDefault: zone.isDefault,
			...(html.includes(`id=\"${anchor}\"`) ? { anchor } : {})
		}];
	}));
}

/**
 * Schema-v2 service writer. It only accepts a saved source snapshot and emits
 * Core's exact source, tuple and digest contracts. The older writer above is
 * intentionally retained for explicit legacy/fixture use.
 */
export async function writeExactCompiledDraftValidation(
	tablePath: string,
	outputDirectory: string,
	expectedIdentity: ExactCompiledDraftIdentity,
	hooks: CompiledDraftValidationHooks = {}
): Promise<ExactCompiledDraftValidationOutput> {
	assertExpectedIdentity(expectedIdentity);
	if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(expectedIdentity.compileJobId)) {
		throw new Error('expected identity must include compileJobId');
	}
	if (hooks.sourcePath === undefined) throw new Error('exact saved-source mode requires sourcePath');
	const sourcePath = hooks.sourcePath;
	return withOutputClaim(tablePath, outputDirectory, async (claim) => {
		const output = claim.path;
		await hooks.afterClaim?.(output);
		await assertOutputClaim(claim, 'post-claim:before-input-read');
		let tableBytes: Buffer;
		let table: LayoutTable;
		try {
			tableBytes = await readFile(tablePath);
			const raw = JSON.parse(tableBytes.toString('utf8')) as Record<string, unknown>;
			table = LayoutTableSchema.parse(raw);
			if (!sameCanonicalContent(raw, table) || recomputedContentHash(table) !== table.contentHash) throw new Error('raw table differs from its schema-normalized representation');
			if (table.clientId !== expectedIdentity.clientId || table.tableVersion !== expectedIdentity.tableVersion || table.contentHash !== expectedIdentity.contentHash) {
				throw new Error('table identity does not match the expected immutable completion');
			}
		} catch (error) {
			const reportPath = await writeFailedCompiledDraftReport(claim, expectedIdentity, error);
			return { report: null, reportPath, evidencePath: null, rawSourceSha256: null };
		}

	try {
		const info = await lstat(sourcePath);
		if (!info.isFile() || info.isSymbolicLink() || info.size > COMPILE_SOURCE_MAX_BYTES) throw new Error('invalid_compile_source_file');
		const sourceSnapshot = await verifyCompileSource(await readFile(sourcePath), table);
		if (!sourceSnapshot) throw new Error('compile_source_identity_refused');
		const rawSourceSha256 = sha256(tableBytes);
		// The source digest comes from the accepted saved table identity; the raw-byte
		// digest above remains independently derived from the immutable object bytes.
		const source = exactSourceIdentity(expectedIdentity, table.builtFrom.approvedCopySet, rawSourceSha256);
		const renderSet = renderExactLayouts(table, sourceSnapshot);
		const validation = await validateRendered(table, {
			layouts: renderSet.layouts.map(({ tuple: _tuple, ...layout }) => layout),
			unrenderable: renderSet.unrenderable
		});
		const reportPath = join(output, 'rendered.json');
		if (!validation.passed || renderSet.layouts.length !== validation.layouts.length || renderSet.unrenderable.length > 0) {
			await assertOutputClaim(claim, 'before-failed-render-report');
			await writeFile(reportPath, `${JSON.stringify({ schemaVersion: 2, passed: false, checkedAt: validation.checkedAt, source, failure: 'exact rendered validation failed', layouts: validation.layouts, unrenderable: validation.unrenderable }, null, 2)}\n`, 'utf8');
			return { report: validation, reportPath, evidencePath: null, rawSourceSha256: null };
		}
		const brand = resolveTableBrand(table);
		if (!brand) throw new Error('unknown_brand');
		const stylesheet = selfContainedStylesheet(await readFile(stylesheetPath(brand), 'utf8'));
		const [images, fonts] = await Promise.all([catalogDataUris(), embeddedPreviewFonts()]);
		const layouts = renderSet.layouts.map((layout, position) => {
			const checked = validation.layouts[position]!;
			return {
				tuple: layout.tuple,
				zones: Object.fromEntries(Object.entries(checked.zones).map(([id, { shown, copy, isDefault }]) => [id, { shown, copy, isDefault }])),
				fallbacks: checked.fallbacks,
				axeViolations: checked.axeViolations,
				...(checked.emptyZones.length ? { emptyZones: checked.emptyZones } : {}),
				...(checked.missingZones.length ? { missingZones: checked.missingZones } : {})
			};
		});
		const exactReport = ExactRenderedReportSchema.parse({
			schemaVersion: 1, source, checkedAt: validation.checkedAt, passed: true,
			renderedLayouts: layouts.length, layouts, unrenderable: [], limitations: validation.limitations
		});
		await assertOutputClaim(claim, 'before-rendered-report');
		await writeFile(reportPath, `${JSON.stringify(exactReport, null, 2)}\n`, 'utf8');
		const pages: Array<{ tuple: ExactRenderedCoverageTuple; path: string; zones: Record<string, { shown: string; copy: Record<string, string>; isDefault: boolean; anchor?: string }> }> = [];
		for (const layout of renderSet.layouts) {
			await assertOutputClaim(claim, `before-page:${pages.length}`);
			const path = exactRenderedPagePath(layout.tuple);
			const document = pageDocument(layout, brand, stylesheet, images, fonts, true);
			assertEmbeddedPageResources(document);
			await mkdir(dirname(join(output, path)), { recursive: true });
			await writeFile(join(output, path), document, { encoding: 'utf8', flag: 'wx' });
			pages.push({ tuple: layout.tuple, path, zones: exactIndexZones(layout, layout.html) });
		}
		const exactIndex = ExactPreviewIndexSchema.parse({ schemaVersion: 1, source, renderedAt: validation.checkedAt, pages });
		const indexPath = join(output, 'previews/index.json');
		await assertOutputClaim(claim, 'before-index');
		await writeFile(indexPath, `${JSON.stringify(exactIndex, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
		const [reportBytes, indexBytes] = await Promise.all([readFile(reportPath), readFile(indexPath)]);
		const previewPages = await Promise.all(pages.map(async (page) => ({ tuple: page.tuple, path: page.path, sha256: sha256(await readFile(join(output, page.path))) })));
		const evidence = ExactRenderedEvidenceManifestSchema.parse({
			schemaVersion: 2, complete: true, kind: 'exact-compiled-draft-render-validation', checkedAt: validation.checkedAt, source,
			report: { path: 'rendered.json', sha256: sha256(reportBytes) },
			index: { path: 'previews/index.json', sha256: sha256(indexBytes) },
			previewPages, limitations: validation.limitations
		});
		const evidencePath = join(output, 'evidence.json');
		const pendingEvidencePath = join(output, 'evidence.pending.json');
		await assertOutputClaim(claim, 'before-evidence-pending');
		await writeFile(pendingEvidencePath, `${JSON.stringify(evidence, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
		await assertOutputClaim(claim, 'before-evidence-publish');
		await rename(pendingEvidencePath, evidencePath);
		return { report: validation, reportPath, evidencePath, rawSourceSha256 };
	} catch (error) {
		return cleanupAfterFailure(error, async () => {
			await assertOutputClaim(claim, 'catch-cleanup:before-evidence-removal');
			await rm(join(output, 'evidence.json'), { force: true });
			await assertOutputClaim(claim, 'catch-cleanup:before-pending-evidence-removal');
			await rm(join(output, 'evidence.pending.json'), { force: true });
			await assertOutputClaim(claim, 'catch-cleanup:before-preview-removal');
			await rm(join(output, 'previews'), { recursive: true, force: true });
			const reportPath = await writeFailedCompiledDraftReport(claim, expectedIdentity, error, 'catch-cleanup:before-failure-report');
			return { report: null, reportPath, evidencePath: null, rawSourceSha256: null };
		});
		}
	});
}
