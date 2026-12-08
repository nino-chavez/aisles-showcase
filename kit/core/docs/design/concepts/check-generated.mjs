import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';

const here = resolve(import.meta.dirname);
const data = (name) => resolve(here, 'data', name);
const title = (id) => id.split('-').map((part) => part[0].toUpperCase() + part.slice(1)).join(' ');

async function draftIds(name) {
  const draft = JSON.parse(await readFile(data(name), 'utf8'));
  return Object.values(draft.rows).flatMap((states) => Object.values(states).flatMap((row) => Object.values(row.zones).flatMap((zone) => [zone.show, ...zone.offered, ...Object.values(zone.copy ?? {}).flatMap((copy) => [copy.show, ...copy.offered])])))
    .filter((value) => value !== 'none')
    .map(title);
}

const rawLabels = new Set([
  ...await draftIds('kibble-draft-1.json'),
  ...await draftIds('kibble-draft-2.synthetic.json'),
  ...await draftIds('dense-client.synthetic.json'),
]);
const files = (await readdir(here)).filter((file) => /^concept-[abc]-.*\.html$/.test(file));
const failures = [];

for (const file of files) {
  const html = `${await readFile(resolve(here, file), 'utf8')}${process.env.CONCEPT_CHECK_INJECT ?? ''}`;
  if (!html.includes(`Concept ${file[8].toUpperCase()}`)) failures.push(`${file}: missing concept label`);
  const external = [...html.matchAll(/https?:\/\/[^'"\s)]+/g)].map((match) => match[0]).filter((url) => !url.startsWith('https://fonts.googleapis.com/'));
  if (external.length) failures.push(`${file}: unexpected external request ${external[0]}`);
  const rendered = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '').replace(/<span class="meta raw-id">[\s\S]*?<\/span>/gi, '');
  if (rendered.includes('>None<')) failures.push(`${file}: renders None for a hidden zone`);
  const textNodes = [...rendered.matchAll(/>([^<]+)</g)].map((match) => match[1].trim());
  if (textNodes.some((text) => /\bnone\b/i.test(text))) failures.push(`${file}: renders none instead of Hidden for this shopper`);
  for (const label of rawLabels) {
    if (textNodes.some((text) => text.endsWith(label))) failures.push(`${file}: renders raw identifier label ${label}`);
  }
}

if (failures.length) throw new Error(failures.join('\n'));
console.log(`Generated concept checks passed (${files.length} pages).`);
