import { render } from 'svelte/server';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import type { RequestDecision } from 'aisles-core';
import AislesBrandDocument from '$lib/testing/AislesBrandDocument.svelte';
import { kibbleBrand } from '$lib/brands/kibble/brand.server.js';
import { kettlewickBrand } from '$lib/brands/kettlewick/brand.server.js';
import { openhourBrand } from '$lib/brands/openhour/brand.server.js';
import type { Brand } from '$lib/brands/types.js';
import { savedSourceFixture } from '$lib/validation/fixtures/saved-source.js';

type Projection = Pick<RequestDecision, 'segment' | 'group' | 'state' | 'pointer' | 'table'>;
type Page = 'home' | 'category-listing' | 'product-detail';
function decision(brand: Brand, page: Page, zoneId: string, category: string, order: string[], state = brand.brandConfig.intentStates[0]!.id): Projection {
 const zone = brand.kit.manifest.pageTypes.find(item => item.id === page)!.zones.find(item => item.id === zoneId)!;
 return { segment: `fixture.1.${state}`, group: 'kit', state,
  pointer: { program: 'on', tableVersion: 'fixture', zones: { [`${page}.${zoneId}`]: 'current' } } as never,
  table: { clientId: brand.clientId, tableVersion: 'fixture', productOrder: { [category]: { [state]: order } },
   rows: { [page]: { [state]: { zones: { [zoneId]: { show: zone.default, offered: [zone.default], reason: 'Synthetic default candidate with active product order' } } } } }
  } as never };
}
function section(brand: Brand, page: Page, zone: string, aisles: Projection) {
 const html = render(AislesBrandDocument, { props: { brand, pageType: page, aisles } }).body;
 const dom = new JSDOM(html);
 const node = dom.window.document.getElementById(`aisles-zone-${zone}`);
 expect(node, `listing ${brand.id}/${page}/${zone} must actually exist`).not.toBeNull();
 const links = [...node!.querySelectorAll<HTMLAnchorElement>('a[href^="/product/"]')];
 const ids = [...new Set(links.map(link => link.getAttribute('href')!.slice('/product/'.length)))];
 const markup = node!.outerHTML.replace(/<!--[\s\S]*?-->/g, '');
 dom.window.close();
 return { ids, markup };
}
const cases = [
 [kibbleBrand, 'home', 'featured-products'], [kibbleBrand, 'category-listing', 'product-grid'],
 [kettlewickBrand, 'home', 'featured-products'], [kettlewickBrand, 'category-listing', 'product-grid'], [kettlewickBrand, 'product-detail', 'related-products'],
 [openhourBrand, 'home', 'featured-products'], [openhourBrand, 'category-listing', 'product-grid'],
] as const;

describe('product cards through Layout, Zone and the brand registry', () => {
 for (const [brand, page, zone] of cases) {
  it(`${brand.id} ${page}: ranked default candidate, append, live stock and exact host fallbacks`, () => {
   const category = brand.catalog.categories()[0]!;
   const catalog = brand.catalog.productsInCategory(category.slug)!;
   const products = page === 'home' ? catalog.slice(0,4) : page === 'product-detail' ? brand.catalog.relatedProducts(catalog[0]!) : catalog;
   const visible = products.filter(product => product.inStock).map(product => product.slug);
   expect(visible.length).toBeGreaterThan(1);
   const active = decision(brand, page, zone, category.slug, [...visible].reverse());
   expect(section(brand,page,zone,active).ids).toEqual([...visible].reverse());
   const partial = structuredClone(active);partial.table!.productOrder[category.slug]![active.state!] = [visible.at(-1)!, 'no-such-product'];
   expect(section(brand,page,zone,partial).ids).toEqual([visible.at(-1)!, ...visible.slice(0,-1)]);
   const control = structuredClone(active);control.group='control';control.segment='default';
   const baseline=section(brand,page,zone,control);
   for(const kind of ['off','unclear','program-off','missing-table','invalid-candidate'] as const){
    const fallback=structuredClone(active);
    if(kind==='off')fallback.pointer.zones[`${page}.${zone}`]='off';
    if(kind==='unclear')fallback.state='unclear';
    if(kind==='program-off')fallback.pointer.program='off';
    if(kind==='missing-table')fallback.table=null;
    if(kind==='invalid-candidate')fallback.table!.rows[page]![active.state!]!.zones[zone]!.show='not-a-candidate';
    expect(section(brand,page,zone,fallback).markup,kind).toBe(baseline.markup);
   }
   const narrowed={...brand,brandConfig:structuredClone(brand.brandConfig)};
   narrowed.brandConfig.policy.zones={...narrowed.brandConfig.policy.zones,[`${page}.${zone}`]:{capabilities:[]}};
   expect(section(narrowed,page,zone,active).markup).toBe(baseline.markup);
  });
 }
 it('renders two different state orders from the same sealed catalog-bound compile',()=>{
  const category=kibbleBrand.catalog.categories()[0]!;
  const products=kibbleBrand.catalog.productsInCategory(category.slug)!;
  const visible=products.filter(product=>product.inStock);
  const {source,table}=savedSourceFixture(undefined,question=>question.context.kind==='product-order'
   ? (question.context.state==='comparing'&&question.subject===visible[0]!.slug?'most-relevant':question.context.state==='deciding'&&question.subject===visible.at(-1)!.slug?'most-relevant':'least-relevant')
   : question.levels[0]!);
  const brand={...kibbleBrand,brandConfig:source.brandConfig,kit:{...kibbleBrand.kit,manifest:source.manifest,copyVariants:source.copyVariants}};
  const sequences:string[][]=[];
  for(const state of ['deciding','comparing']){
   const active=decision(brand,'category-listing','product-grid',category.slug,[],state);active.table=table;active.pointer.tableVersion=table.tableVersion;
   const expected=table.productOrder[category.slug]![state]!.filter(id=>products.find(product=>product.slug===id)?.inStock);
   expect(section(brand,'category-listing','product-grid',active).ids).toEqual(expected);sequences.push(expected);
  }
  expect(sequences[0]).not.toEqual(sequences[1]);
 });
 it('the card-order check rejects missing cards instead of accepting sorted -1 positions',()=>{
  const brand=kibbleBrand,category=brand.catalog.categories()[0]!;
  const active=decision(brand,'category-listing','product-grid',category.slug,[]);
  expect(()=>expect(section(brand,'category-listing','product-grid',active).ids).toEqual(['missing-card'])).toThrow();
 });
});


describe('declared product-order category source', () => {
 it('uses the named field for a mixed-category shelf and fails closed when that field is missing', async () => {
  const factories = [
   [kibbleBrand, (await import('$lib/brands/kibble/aisles-registry.js')).createKibbleRegistry, 'KibbleFeaturedGrid.svelte'],
   [kettlewickBrand, (await import('$lib/brands/kettlewick/aisles-registry.js')).createKettlewickRegistry, 'KettlewickFeaturedGrid.svelte'],
   [openhourBrand, (await import('$lib/brands/openhour/aisles-registry.js')).createOpenhourRegistry, 'home-featured-shelf.svelte'],
  ] as const;
  for (const [brand, factory, component] of factories) {
   const category = brand.catalog.categories()[0]!;
   const products = brand.catalog.productsInCategory(category.slug)!.filter(p => p.inStock).slice(0,3);
   const mixed = products.map((p,i) => ({...p,category:i === 0 ? 'category-a' : 'category-b'}));
   const expected = mixed.map(p=>p.slug).reverse();
   const active = decision(brand,'home','featured-products','category-b',expected);
   active.table!.productOrder['category-a'] = {[active.state!]:mixed.map(p=>p.slug)};
   const registered = factory({featured:mixed,productOrderFields:{'featured-category':'category-b'},aisles:active}).get(component)!;
   const scope = {zone:'home.featured-products',productOrderingAllowed:true,productOrder:{categoryFrom:'field' as const,field:'featured-category'}};
   expect((registered.resolveProps({products:'products'},scope).products as typeof mixed).map(p=>p.slug)).toEqual(expected);
   expect(()=>registered.resolveProps({products:'products'},{...scope,productOrder:{categoryFrom:'field',field:'wrong-field'}})).toThrow('category is unavailable');
  }
 });
 it('renders the unchanged host fallback when the declared field cannot be resolved', () => {
  const brand = {...kibbleBrand,kit:{...kibbleBrand.kit,manifest:structuredClone(kibbleBrand.kit.manifest)}};
  brand.kit.manifest.pageTypes.find(p=>p.id==='home')!.zones.find(z=>z.id==='featured-products')!.productOrder = {categoryFrom:'field',field:'missing-field'};
  const category = brand.catalog.categories()[0]!;
  const active = decision(brand,'home','featured-products',category.slug,['night-bowl','harbor-harvest','meadow-mix']);
  const control = structuredClone(active);control.segment='default';control.group='control';
  expect(section(brand,'home','featured-products',active).markup).toBe(section(brand,'home','featured-products',control).markup);
 });
});
