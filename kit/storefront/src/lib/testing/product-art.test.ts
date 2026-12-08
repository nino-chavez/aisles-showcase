import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const gearArt = [
	['trail-lead.svg', 'Trail Lead'],
	['home-base-bed.svg', 'Home Base Bed'],
	['field-bowl.svg', 'Field Bowl'],
	['rainy-day-shell.svg', 'Rainy Day Shell']
] as const;

describe('Kibble product art', () => {
	it('keeps gear names above the product inner curve and product art uncropped', () => {
		for (const [file, label] of gearArt) {
			const svg = readFileSync(join(root, 'static/catalog', file), 'utf8');
			const labelY = Number(svg.match(new RegExp(`<text x="300" y="(\\d+)"[^>]*>${label}</text>`))?.[1]);
			expect(labelY, `${file} ${label}`).toBeLessThan(245);
		}

	const css = readFileSync(join(root, 'src/lib/brands/kibble/components/kibble-reference.css'), 'utf8');
		// Card images take the art's own shape, so nothing is cropped and no background shows around it.
		for (const file of readdirSync(join(root, 'static/catalog')).filter((name) => name.endsWith('.svg'))) {
			const svg = readFileSync(join(root, 'static/catalog', file), 'utf8');
			expect(svg, file).toContain('viewBox="0 0 600 500"');
			// A square background panel: rounded corners showed as light notches against the card.
			expect(svg, file).toContain('<rect width="600" height="500" fill="#f8f4ea"/>');
		}
		const cardImage = css.match(/\.kc-reference-product-card img \{([^}]*)\}/)?.[1] ?? '';
		expect(cardImage).toContain('aspect-ratio:1.2;');
		expect(cardImage).toContain('height:auto;');
		// The bag's line art takes the same shape, for the same reason.
		const bagImage = css.match(/\.kc-reference-bag__line img \{([^}]*)\}/)?.[1] ?? '';
		expect(bagImage).toContain('aspect-ratio:6 / 5;');
		expect(bagImage).toContain('height:auto;');
		expect(bagImage).toContain('width:10rem;');
		expect(css).toContain('.kc-reference-pdp__primary-image { background:var(--paper); }');
	});
});
