import { kibbleBrandConfig, kibbleCopyVariants, kibblePageManifest } from 'aisles-core/reference/kibble';
import type { BrandPresentation } from '../types.js';
import { createKibbleRegistry } from './aisles-registry.js';
import { formatPrice, routineNameForCategory } from './catalog/kibble-presentation.js';
import KibbleFooter from './components/KibbleFooter.svelte';
import KibbleHeader from './components/KibbleHeader.svelte';
import CategoryPage from './components/CategoryPage.svelte';
import HomePage from './components/HomePage.svelte';
import ProductDetailPage from './components/ProductDetailPage.svelte';
import SearchPage from './components/SearchPage.svelte';

export const kibblePresentation: BrandPresentation = {
	Header: KibbleHeader,
	Footer: KibbleFooter,
	HomePage,
	CategoryPage,
	ProductDetailPage,
	SearchPage,
	formatPrice,
	routineNameForCategory,
	stylesheet: 'kibble-reference.css',
	createRegistry: createKibbleRegistry,
	kit: { manifest: kibblePageManifest, brandConfig: kibbleBrandConfig, copyVariants: kibbleCopyVariants }
};
