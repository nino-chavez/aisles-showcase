import { kettlewickBrandConfig, kettlewickCopyVariants, kettlewickPageManifest } from 'aisles-core/reference/kettlewick';
import type { BrandPresentation } from '../types.js';
import { createKettlewickRegistry } from './aisles-registry.js';
import { formatPrice, routineNameForCategory } from './catalog/kettlewick-presentation.js';
import KettlewickFooter from './components/KettlewickFooter.svelte';
import KettlewickHeader from './components/KettlewickHeader.svelte';
import CategoryPage from './components/CategoryPage.svelte';
import HomePage from './components/HomePage.svelte';
import ProductDetailPage from './components/ProductDetailPage.svelte';
import SearchPage from './components/SearchPage.svelte';

export const kettlewickPresentation: BrandPresentation = { Header: KettlewickHeader, Footer: KettlewickFooter, HomePage, CategoryPage, ProductDetailPage, SearchPage, formatPrice, routineNameForCategory, stylesheet: 'kettlewick-editorial-pantry.css', createRegistry: createKettlewickRegistry, kit: { manifest: kettlewickPageManifest, brandConfig: kettlewickBrandConfig, copyVariants: kettlewickCopyVariants } };
