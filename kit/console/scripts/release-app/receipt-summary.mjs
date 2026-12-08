// Prints the per-criterion and per-step tables of a publication-scope receipt as Markdown.
// Usage: node scripts/release-app/receipt-summary.mjs docs/reviews/2026-10-06-three-app-browser/<runId>/receipt.json
import { readFile } from 'node:fs/promises';

const receipt = JSON.parse(await readFile(process.argv[2], 'utf8'));
const cell = value => String(value ?? '').replaceAll('|', '\\|').replace(/\s+/g, ' ');
const order = id => id.replace(/\D+/g, '.').split('.').filter(Boolean).map(Number);
const rank = { failed: 0, blocked: 1, open: 2, passed: 3 };
console.log(`Run ${receipt.runId}: ${receipt.outcome}${receipt.mutation ? ` (negative control: ${receipt.mutation})` : ''}. ${receipt.startedAt} to ${receipt.finishedAt}.\n`);
console.log('| Criterion | Result | What was observed |\n|---|---|---|');
for (const id of Object.keys(receipt.criteria ?? {}).sort((a, b) => { const x = order(a), y = order(b); return x[0] - y[0] || x[1] - y[1]; })) {
	const entries = receipt.criteria[id];
	// A criterion's overall result is its worst recorded entry; every entry is listed.
	const overall = entries.map(entry => entry.status).sort((a, b) => rank[a] - rank[b])[0];
	console.log(`| ${id} | ${overall} | ${entries.map(entry => `${entry.status}: ${cell(entry.note)}`).join(' / ')} |`);
}
console.log('\n| Step | Status |\n|---|---|');
for (const step of receipt.steps ?? []) console.log(`| ${cell(step.name)} | ${step.status}${step.error ? `: ${cell(step.error).slice(0, 160)}` : ''} |`);
