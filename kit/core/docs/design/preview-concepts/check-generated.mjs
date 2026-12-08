import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Script } from 'node:vm';

const root = new URL('.', import.meta.url);
const files = (await readdir(root)).filter((file) => /^concept-[abc]-(active|draft|dense|empty|failure|large-text|high-contrast)\.html$/.test(file));
const source = JSON.parse(await readFile(join(root.pathname, 'data/kibble-preview.json'), 'utf8'));
const rawShopperSentences = source.intentStates.map(({ testSentence }) => testSentence);

if (files.length !== 21) throw new Error(`Expected 21 concept files, found ${files.length}.`);

for (const file of files) {
  const html = await readFile(join(root.pathname, file), 'utf8');
  if (!html.startsWith('<!doctype html>') || !html.includes('</html>')) throw new Error(`${file} is not a complete HTML document.`);
  const concept = new RegExp(`Concept ${file[8].toUpperCase()}[^<]{0,40}, synthetic data`);
  if (!concept.test(html)) throw new Error(`${file} is missing its visible concept label.`);
  // Every inline script must compile: a TypeScript template turned "\\'" into a bare apostrophe once, and every page
  // rendered blank while this check, which only parsed the HTML, passed.
  for (const [, code] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    try { new Script(code, { filename: file }); } catch (error) { throw new Error(`${file} has an inline script that does not compile: ${error.message}`); }
  }
  // Each file must run its own concept's layout: all three once rendered concept C.
  const letter = /"concept":"([abc])"/.exec(html)?.[1];
  if (letter !== file[8]) throw new Error(`${file} embeds concept ${letter}, not ${file[8]}.`);
  const external = [...html.matchAll(/https:\/\/[^"'<>\s]+/g)].map((match) => match[0]);
  if (external.some((url) => !url.startsWith('https://fonts.googleapis.com'))) throw new Error(`${file} contains a non-Google-Fonts external request.`);
  for (const sentence of rawShopperSentences) {
    if (html.includes(sentence)) throw new Error(`${file} contains a raw shopper test sentence.`);
  }
  const explanation = /function zoneCards\(x\)\{([\s\S]*?)\}\s*function renderA/.exec(html)?.[1];
  if (!explanation) throw new Error(`${file} has no rendered section explanation.`);
  if (explanation.includes('provider choice')) throw new Error(`${file} exposes provider choice in a rendered explanation.`);
}

console.log(`checked ${files.length} generated HTML files`);
