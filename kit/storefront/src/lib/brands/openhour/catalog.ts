import source from './catalog/openhour.synthetic.json';
import { categoryPresentation, routineNameForCategory, type OpenhourCategorySlug } from './catalog/openhour-presentation.js';
export type OpenhourProduct = (typeof source.products)[number];
export type OpenhourCategory = { slug: OpenhourCategorySlug; name: string };
export function categories(): OpenhourCategory[] { return Object.entries(categoryPresentation).map(([slug, { name }]) => ({ slug: slug as OpenhourCategorySlug, name })); }
export function productsInCategory(slug: string): OpenhourProduct[] | undefined { if (!(slug in categoryPresentation)) return undefined; return source.products.filter((product) => product.category === slug); }
export function productBySlug(slug: string): OpenhourProduct | undefined { return source.products.find((product) => product.slug === slug); }
export function productBySku(sku: string): OpenhourProduct | undefined { return source.products.find((product) => product.sku.toUpperCase() === sku.toUpperCase()); }
export function relatedProducts(product: OpenhourProduct): OpenhourProduct[] { return source.products.filter((candidate) => candidate.category === product.category && candidate.slug !== product.slug).slice(0, 4); }
export function searchProducts(query: string | null | undefined): OpenhourProduct[] { const term = query?.trim().toLocaleLowerCase(); if (!term) return []; return source.products.filter((product) => [product.name, product.description, product.sku, product.category, ...Object.values(product.attributes), ...Object.values(product.specifications)].some((value) => value.toLocaleLowerCase().includes(term))); }
export { source as openhourSyntheticCatalog, routineNameForCategory };
