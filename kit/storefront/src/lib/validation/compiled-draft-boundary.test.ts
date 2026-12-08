import { renameSync, symlinkSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { LayoutTable } from 'aisles-core';
import draft from '$lib/testing/tables/kibble-draft-6.json';
import { writeCompiledDraftValidation, writeExactCompiledDraftValidation } from './command.js';
import { renderLayouts } from './render-layouts.js';

const faults = vi.hoisted(() => ({ evidenceWrite: false, externalStyle: false, failureReportWrite: false, removeOutputAtSourceCheck: null as string | null }));
const outputHandles = vi.hoisted(() => new Map<string, { closed: boolean }>());
vi.mock('node:fs/promises', async (original) => {
	const real = await original<typeof import('node:fs/promises')>();
	return {
		...real,
		open: async (...args: Parameters<typeof real.open>) => {
			const handle = await real.open(...args);
			const state = { closed: false };
			outputHandles.set(String(args[0]), state);
			return new Proxy(handle, {
				get(target, property) {
					if (property === 'close') return async () => {
						state.closed = true;
						return target.close();
					};
					const value = Reflect.get(target, property, target);
					return typeof value === 'function' ? value.bind(target) : value;
				}
			}) as typeof handle;
		},
		lstat: async (...args: Parameters<typeof real.lstat>) => {
			if (faults.removeOutputAtSourceCheck && String(args[0]).endsWith('/source.json')) {
				const output = faults.removeOutputAtSourceCheck;
				faults.removeOutputAtSourceCheck = null;
				renameSync(output, `${output}-original`);
				throw new Error('injected source inspection failure');
			}
			return real.lstat(...args);
		},
		readFile: async (...args: Parameters<typeof real.readFile>) => {
			const content = await real.readFile(...args);
			if (faults.externalStyle && String(args[0]).endsWith('/kibble-reference.css')) {
				return `${content}\n.probe { background-image: url(//example.invalid/test.svg); }`;
			}
			return content;
		},
		writeFile: async (...args: Parameters<typeof real.writeFile>) => {
			await real.writeFile(...args);
			if (faults.failureReportWrite && String(args[0]).endsWith('/rendered.json')) {
				throw Object.assign(new Error('injected failure-report write'), { code: 'EACCES' });
			}
			if (faults.evidenceWrite && String(args[0]).includes('evidence')) {
				throw new Error('injected failure after writing evidence bytes');
			}
		}
	};
});

const directories: string[] = [];
afterEach(async () => {
	faults.evidenceWrite = false;
	faults.externalStyle = false;
	faults.failureReportWrite = false;
	faults.removeOutputAtSourceCheck = null;
	outputHandles.clear();
	await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function setup() {
	const directory = await realpath(await mkdtemp(join(tmpdir(), 'aisles-draft-boundary-')));
	directories.push(directory);
	const input = join(directory, 'draft.json');
	await writeFile(input, JSON.stringify(draft));
	return { directory, input, expected: draft as LayoutTable };
}

it('keeps the claimed directory handle through work and releases it after generic success and exact pre-work failure', { timeout: 20_000 }, async () => {
	const generic = await setup();
	const genericOutput = join(generic.directory, 'generic-result');
	const genericResult = await writeCompiledDraftValidation(generic.input, genericOutput, generic.expected, {
		afterClaim: async (path) => {
			expect(outputHandles.get(path)).toEqual({ closed: false });
		}
	});
	expect(genericResult.evidencePath).toBe(join(genericOutput, 'evidence.json'));
	expect(outputHandles.get(genericOutput)).toEqual({ closed: true });

	const exact = await setup();
	const exactOutput = join(exact.directory, 'exact-result');
	await expect(writeExactCompiledDraftValidation(exact.input, exactOutput, {
		...exact.expected, compileJobId: '11111111-1111-4111-8111-111111111111'
	}, {
		sourcePath: exact.input,
		afterClaim: async (path) => {
			expect(outputHandles.get(path)).toEqual({ closed: false });
			throw new Error('injected after-claim failure');
		}
	})).rejects.toThrow('injected after-claim failure');
	expect(outputHandles.get(exactOutput)).toEqual({ closed: true });
});

it('grants an output directory to only one concurrent run', { timeout: 20_000 }, async () => {
	const { directory, input, expected } = await setup();
	const output = join(directory, 'result');
	const results = await Promise.allSettled([
		writeCompiledDraftValidation(input, output, expected),
		writeCompiledDraftValidation(input, output, expected)
	]);
	expect(results.filter((result) => result.status === 'fulfilled' && result.value.evidencePath)).toHaveLength(1);
	expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
});

it('refuses output through a symlinked parent before creating evidence', async () => {
	const { directory, input, expected } = await setup();
	const link = join(directory, 'alias');
	await symlink(directory, link);
	await expect(writeCompiledDraftValidation(input, join(link, 'result'), expected))
		.rejects.toThrow(/symlink|symbolic/i);
});

it('rejects a post-claim output replacement without writing or cleaning the sentinel directory', async () => {
	const { directory, input, expected } = await setup();
	const output = join(directory, 'result');
	const moved = join(directory, 'claimed-output');
	await realpath(await mkdtemp(join(directory, 'aisles-sentinel-'))).then(async (path) => {
		await writeFile(join(path, 'unchanged.txt'), 'sentinel bytes', 'utf8');
		await expect(writeCompiledDraftValidation(input, output, expected, {
			afterClaim: async () => {
				await rename(output, moved);
				await symlink(path, output);
			}
		})).rejects.toThrow('identity changed');
		expect(await readFile(join(path, 'unchanged.txt'), 'utf8')).toBe('sentinel bytes');
		await expect(readFile(join(path, 'evidence.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
	});
});

it('rejects a post-claim ordinary-directory replacement without writing or cleaning the sentinel directory', async () => {
	const { directory, input, expected } = await setup();
	const output = join(directory, 'result');
	const moved = join(directory, 'claimed-output');
	await expect(writeCompiledDraftValidation(input, output, expected, {
		afterClaim: async () => {
			await rename(output, moved);
			await mkdir(output);
			await writeFile(join(output, 'unchanged.txt'), 'sentinel bytes', 'utf8');
		}
	})).rejects.toThrow('identity changed');
	expect(await readFile(join(output, 'unchanged.txt'), 'utf8')).toBe('sentinel bytes');
	expect(await readdir(output)).toEqual(['unchanged.txt']);
	await expect(readFile(join(output, 'evidence.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
});

it('does not retain a success marker when the evidence write loses its acknowledgement', { timeout: 20_000 }, async () => {
	const { directory, input, expected } = await setup();
	const output = join(directory, 'result');
	faults.evidenceWrite = true;
	const result = await writeCompiledDraftValidation(input, output, expected);
	expect(result.evidencePath).toBeNull();
	await expect(readFile(join(output, 'evidence.json'))).rejects.toMatchObject({ code: 'ENOENT' });
	await expect(readFile(join(output, 'evidence.pending.json'))).rejects.toMatchObject({ code: 'ENOENT' });
});

// A protocol-relative URL still needs the network even though it has no http: prefix.
it('refuses protocol-relative stylesheet resources instead of calling the preview offline', { timeout: 20_000 }, async () => {
	const { directory, input, expected } = await setup();
	faults.externalStyle = true;
	const result = await writeCompiledDraftValidation(input, join(directory, 'external-style'), expected);
	expect(result.evidencePath).toBeNull();
	expect(JSON.parse(await readFile(result.reportPath, 'utf8')).failure).toContain('external');
});

it('does not clean or write through a replacement made during rendering', { timeout: 20_000 }, async () => {
	const { directory, input, expected } = await setup();
	const output = join(directory, 'result');
	const sentinel = await mkdtemp(join(directory, 'render-sentinel-'));
	await writeFile(join(sentinel, 'keep.txt'), 'keep');
	await expect(writeCompiledDraftValidation(input, output, expected, {
		renderLayouts(table) {
			const set = renderLayouts(table);
			renameSync(output, join(directory, 'original-output'));
			symlinkSync(sentinel, output);
			return set;
		}
	})).rejects.toThrow('identity changed');
	expect(await readdir(sentinel)).toEqual(['keep.txt']);
	expect(await readFile(join(sentinel, 'keep.txt'), 'utf8')).toBe('keep');
});

it('retains the renderer error when cleanup also loses the output claim', async () => {
	const { directory, input, expected } = await setup();
	const output = join(directory, 'result');
	const sentinel = await mkdtemp(join(directory, 'cleanup-sentinel-'));
	await writeFile(join(sentinel, 'keep.txt'), 'keep');

	try {
		await writeCompiledDraftValidation(input, output, expected, {
			renderLayouts() {
				renameSync(output, join(directory, 'original-output'));
				symlinkSync(sentinel, output);
				throw new Error('injected renderer failure');
			}
		});
		expect.unreachable('the renderer failure and failed cleanup must reject');
	} catch (error) {
		expect(error).toBeInstanceOf(AggregateError);
		const failures = (error as AggregateError).errors as Error[];
		expect(failures.map(({ message }) => message)).toEqual(expect.arrayContaining([
			'injected renderer failure',
			expect.stringContaining('output directory identity changed after the exclusive claim')
		]));
		expect(failures[1]).toMatchObject({
			phase: 'catch-cleanup:before-evidence-removal',
			expected: { type: 'directory', symbolicLink: false },
			observed: { type: 'symbolic-link', symbolicLink: true }
		});
	}

	expect(await readFile(join(sentinel, 'keep.txt'), 'utf8')).toBe('keep');
	await expect(readFile(join(sentinel, 'evidence.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
});

it('preserves an exact-writer source failure without claiming an unavailable identity changed', async () => {
	const { directory, input, expected } = await setup();
	const output = join(directory, 'result');
	faults.removeOutputAtSourceCheck = output;
	try {
		await writeExactCompiledDraftValidation(input, output, {
			...expected, compileJobId: '11111111-1111-4111-8111-111111111111'
		}, { sourcePath: join(directory, 'source.json') });
		expect.unreachable('the source failure and unavailable output identity must reject');
	} catch (error) {
		expect(error).toBeInstanceOf(AggregateError);
		expect((error as Error).message).toContain('compiled-draft processing failed');
		const failures = (error as AggregateError).errors as Error[];
		expect(failures[0].message).toBe('injected source inspection failure');
		expect(failures[1].message).toContain('identity could not be observed');
		expect(failures[1].message).not.toContain('identity changed');
		expect(failures[1]).toMatchObject({
			phase: 'catch-cleanup:before-evidence-removal',
			observed: { type: 'unavailable', errorCode: 'ENOENT' }
		});
	}
	await expect(readFile(join(`${output}-original`, 'evidence.json'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('does not call an ordinary cleanup write failure an ownership failure', async () => {
	const { directory, input, expected } = await setup();
	faults.failureReportWrite = true;
	await expect(writeCompiledDraftValidation(input, join(directory, 'result'), expected, {
		renderLayouts() { throw new Error('injected renderer failure'); }
	})).rejects.toMatchObject({
		message: 'compiled-draft processing failed and output cleanup failed: Error (EACCES)',
		errors: [expect.objectContaining({ message: 'injected renderer failure' }),
			expect.objectContaining({ message: 'injected failure-report write', code: 'EACCES' })]
	});
	await expect(readFile(join(directory, 'result/evidence.json'))).rejects.toMatchObject({ code: 'ENOENT' });
});
