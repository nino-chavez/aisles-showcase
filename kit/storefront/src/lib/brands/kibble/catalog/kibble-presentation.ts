export const categoryPresentation = {
	'dog-food': { name: 'Dog food', routineName: 'Mealtime' },
	wellness: { name: 'Wellness', routineName: 'Small moments' },
	gear: { name: 'Gear', routineName: 'At home & out' }
} as const;

export type KibbleCategorySlug = keyof typeof categoryPresentation;

export function routineNameForCategory(category: string): string {
	return categoryPresentation[category as KibbleCategorySlug]?.routineName ?? category;
}

export function formatPrice(price: number): string {
	return `$${price.toFixed(Number.isInteger(price) ? 0 : 2)}`;
}

export function formatAttributeLabel(attribute: string): string {
	const words = attribute.replace(/([a-z])([A-Z])/g, '$1 $2').toLocaleLowerCase();
	return words.replace(/^./, (character) => character.toUpperCase());
}
