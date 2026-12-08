export const categoryPresentation = {
	'espresso-machine-parts': { name: 'Espresso machine parts', aisleName: 'Espresso machine parts' },
	'cups-and-lids': { name: 'Cups and lids', aisleName: 'Cups and lids' },
	syrups: { name: 'Syrups', aisleName: 'Syrups' },
	'cleaning-supplies': { name: 'Cleaning supplies', aisleName: 'Cleaning supplies' }
} as const;

export type OpenhourCategorySlug = keyof typeof categoryPresentation;
export function routineNameForCategory(category: string): string { return categoryPresentation[category as OpenhourCategorySlug]?.aisleName ?? category; }
export function formatPrice(price: number): string { return `$${price.toFixed(2)}`; }
export function formatAttributeLabel(attribute: string): string { return attribute.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (letter) => letter.toUpperCase()); }
