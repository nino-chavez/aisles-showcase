import { describe, expect, it } from 'vitest';

import { formatAttributeLabel, formatPrice, routineNameForCategory } from '$lib/brands/kibble/catalog/kibble-presentation.js';

describe('Kibble catalog presentation helpers', () => {
	it('uses the routine names shown in navigation for catalog categories', () => {
		expect(routineNameForCategory('dog-food')).toBe('Mealtime');
		expect(routineNameForCategory('wellness')).toBe('Small moments');
		expect(routineNameForCategory('gear')).toBe('At home & out');
	});

	it('shows whole-dollar prices without cents and keeps meaningful cents', () => {
		expect(formatPrice(28)).toBe('$28');
		expect(formatPrice(28.5)).toBe('$28.50');
	});

	it('turns camel-cased catalog attributes into readable labels', () => {
		expect(formatAttributeLabel('lifeStage')).toBe('Life stage');
		expect(formatAttributeLabel('protein')).toBe('Protein');
	});
});
