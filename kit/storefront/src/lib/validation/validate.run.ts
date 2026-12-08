import { expect, it } from 'vitest';

import { writeCompiledDraftValidation, writeExactCompiledDraftValidation, writeRenderedValidation } from '$lib/validation/command.js';

it('validates and writes the requested rendered table artifacts', async () => {
	const tablePath = process.env.VALIDATE_TABLE;
	const outputDirectory = process.env.VALIDATE_OUT;
	if (!tablePath || !outputDirectory) {
		throw new Error('VALIDATE_TABLE and VALIDATE_OUT are required');
	}

	const mode = process.env.VALIDATE_MODE ?? 'stamped';
	if (mode === 'compiled-draft' || mode === 'saved-source') {
		const clientId = process.env.VALIDATE_CLIENT_ID;
		const tableVersion = process.env.VALIDATE_TABLE_VERSION;
		const contentHash = process.env.VALIDATE_CONTENT_HASH;
		if (!clientId || !tableVersion || !contentHash) {
			throw new Error('compiled-draft mode requires VALIDATE_CLIENT_ID, VALIDATE_TABLE_VERSION, and VALIDATE_CONTENT_HASH');
		}
		const sourcePath = process.env.VALIDATE_SOURCE;
		if (mode === 'saved-source' && !sourcePath) throw new Error('saved-source mode requires VALIDATE_SOURCE');
		const compileJobId = process.env.VALIDATE_COMPILE_JOB_ID;
		if (mode === 'saved-source' && !compileJobId) throw new Error('saved-source mode requires VALIDATE_COMPILE_JOB_ID');
		const result = mode === 'saved-source'
			? await writeExactCompiledDraftValidation(tablePath, outputDirectory, { clientId, tableVersion, contentHash, compileJobId: compileJobId! }, { sourcePath })
			: await writeCompiledDraftValidation(tablePath, outputDirectory, { clientId, tableVersion, contentHash });
		const { report, evidencePath } = result;
		expect(report?.passed, `compiled draft validation failed; inspect ${outputDirectory}/rendered.json`).toBe(true);
		expect(evidencePath, `compiled draft validation did not complete; inspect ${outputDirectory}/rendered.json`).not.toBeNull();
		return;
	}
	if (mode !== 'stamped') throw new Error(`unsupported VALIDATE_MODE ${mode}`);

	const { report } = await writeRenderedValidation(tablePath, outputDirectory);
	expect(
		report.passed,
		`rendered validation failed; inspect ${outputDirectory}/rendered.json`
	).toBe(true);
});
