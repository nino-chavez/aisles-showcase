import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, readlink } from 'node:fs/promises';
import { relative, resolve } from 'node:path';

export function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

// The frozen checkout contains three deliberately separate layers. Source ignores
// reproducible outputs; dependencies include all installed package code; build is
// exactly the tree that the local Workers harness serves.
export async function treeSha256(root, { ignore = [] } = {}) {
	const ignored = new Set(ignore);
	const entries = [];
	async function visit(directory) {
		for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
			if (ignored.has(entry.name)) continue;
			const path = resolve(directory, entry.name);
			const name = relative(root, path);
			const stat = await lstat(path);
			if (stat.isDirectory()) { entries.push(`d ${name}`); await visit(path); }
			else if (stat.isFile()) entries.push(`f ${name} ${sha256(await readFile(path))}`);
			else if (stat.isSymbolicLink()) entries.push(`l ${name} ${await readlink(path)}`);
			else entries.push(`x ${name}`);
		}
	}
	await visit(root);
	return sha256(entries.join('\n'));
}

export async function frozenBuildFingerprints(root) {
	return {
		sourceSha256: await treeSha256(root, { ignore: ['node_modules', '.svelte-kit', '.artifacts', '.wrangler', '.frozen-source.json', '.local-demo-build.json'] }),
		dependenciesSha256: await treeSha256(resolve(root, 'node_modules')),
		buildSha256: await treeSha256(resolve(root, '.svelte-kit/cloudflare')),
	};
}

export function bindPreparedSources({ receipt, expectedBuilds, actualBuilds, preparedIntegritySha256 }) {
	if (!expectedBuilds) return;
	if (JSON.stringify(actualBuilds) !== JSON.stringify(expectedBuilds)) throw new Error('actual frozen source, dependency, or served build differs from the local preparation receipt');
	const actualIntegrity = sha256(JSON.stringify(actualBuilds));
	if (preparedIntegritySha256 !== actualIntegrity) throw new Error('prepared frozen-build integrity hash differs from the local preparation receipt');
	receipt.sources = { ...receipt.sources, frozenBuilds: actualBuilds, preparedIntegritySha256: actualIntegrity };
}
