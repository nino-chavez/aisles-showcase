export const categoryPresentation = {
	cookware: { name: 'Cookware', routineName: 'At the stove' },
	tableware: { name: 'Tableware', routineName: 'At the table' },
	'pantry-storage': { name: 'Pantry storage', routineName: 'Keep close' },
	linens: { name: 'Linens', routineName: 'Set the room' }
} as const;

export type KettlewickCategorySlug = keyof typeof categoryPresentation;

export function routineNameForCategory(category: string): string {
	return categoryPresentation[category as KettlewickCategorySlug]?.routineName ?? category;
}

const productTypeBySlug: Record<string, string> = {
	'harth-pan': 'skillet', 'morrow-dutch-oven': 'Dutch oven', 'tideline-saucepan': 'saucepan', 'morrow-stockpot': 'stockpot', 'bakewell-dish': 'baking dish', 'ashwood-turner': 'turner',
	'meadow-dinner-plate': 'dinner plate', 'meadow-side-plate': 'side plate', 'low-tide-bowl': 'serving bowl', 'column-glass': 'drinking glass', 'gathering-pitcher': 'pitcher', 'hollow-serving-spoon': 'serving spoon',
	'clearline-canister': 'storage canister', 'pantry-label-set': 'label set', 'daily-crock': 'utensil crock', 'market-basket': 'market basket', 'stone-lidded-jar': 'lidded jar', 'sunday-board': 'cutting board',
	'linen-weave-napkin': 'napkin', 'reed-runner': 'table runner', 'field-apron': 'apron', 'window-cloth': 'tea towel', 'hearth-trivet': 'trivet', 'supper-throw': 'throw'
};

export function productTypeForSlug(slug: string): string {
	return productTypeBySlug[slug] ?? 'household piece';
}

export function formatPrice(price: number): string {
	return `$${price.toFixed(Number.isInteger(price) ? 0 : 2)}`;
}

export function formatAttributeLabel(attribute: string): string {
	const words = attribute.replace(/([a-z])([A-Z])/g, '$1 $2').toLocaleLowerCase();
	return words.replace(/^./, (character) => character.toUpperCase());
}
