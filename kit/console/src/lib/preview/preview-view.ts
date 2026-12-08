import type { PreviewLoad } from '$lib/server/previews';

export type PreviewSelection = {
	table: string | null;
	page: string | null;
	shopper: string | null;
	arm: string | null;
	view: PreviewView;
	step: number | null;
	render?: string | null;
};

export type PreviewView = 'page' | 'side' | 'walkthrough';

export type ReadyPreview = Extract<PreviewLoad, { kind: 'ready' }>;

export function previewFrameUrl(clientId: string, ready: ReadyPreview, path: string, anchor?: string): string {
	const base = ready.renderRequestId ? `/stores/${encodeURIComponent(clientId)}/renders/${ready.renderRequestId}/pages/previews/`
		: `/stores/${encodeURIComponent(clientId)}/preview/${ready.table.tableVersion}/pages/`;
	return `${base}${path}${anchor ? `#${anchor}` : ''}`;
}

export type PreviewEntry = {
	index: ReadyPreview['index']['pages'][number];
	explanation: ReadyPreview['pages'][number];
};

export type PreviewLink = (changes: Partial<PreviewSelection>) => string;

export type PreviewSelectionState = {
	all: PreviewEntry[];
	pages: PreviewEntry[];
	shoppers: PreviewEntry[];
	selectedPage: PreviewEntry;
	pageEntries: PreviewEntry[];
	selectedShopper: PreviewEntry;
	arms: PreviewEntry[];
	selected: PreviewEntry;
};

const unique = <T>(items: T[], key: (item: T) => string) =>
	items.filter((item, index) => items.findIndex((other) => key(other) === key(item)) === index);

export function previewEntries(ready: ReadyPreview): PreviewEntry[] {
	return ready.index.pages.map((index, position) => ({ index, explanation: ready.pages[position]! }));
}

export function selectPreview(ready: ReadyPreview, selection: PreviewSelection): PreviewSelectionState {
	const all = previewEntries(ready);
	const pages = unique(all, (entry) => entry.index.pageType);
	const shoppers = unique(all, (entry) => entry.index.state);
	const selectedPage = pages.find((entry) => entry.index.pageType === selection.page) ?? pages[0]!;
	const pageEntries = all.filter((entry) => entry.index.pageType === selectedPage.index.pageType);
	const selectedShopper = pageEntries.find((entry) => entry.index.state === selection.shopper) ?? pageEntries[0]!;
	const arms = pageEntries.filter((entry) => entry.index.state === selectedShopper.index.state);
	const selected = arms.find((entry) => entry.index.arm === selection.arm) ?? arms[0]!;

	return { all, pages, shoppers, selectedPage, pageEntries, selectedShopper, arms, selected };
}


/** Carry only preview selection fields; the return destination is always this store and exact render. */
export function previewReturnHref(clientId:string,renderId:string,selection:string|null):string {
 const incoming=new URLSearchParams(selection&&selection.length<=4096?selection:'');
 const params=new URLSearchParams();
 for(const key of ['table','page','shopper','arm','view','step']) {const value=incoming.get(key);if(value!==null&&value.length<=256)params.set(key,value);}
 params.set('render',renderId);
 return `/stores/${encodeURIComponent(clientId)}/preview?${params}`;
}

export function exactReviewHref(clientId:string,renderId:string,pagePath:string,selection:PreviewSelection):string {
 const from=new URLSearchParams();
 for(const [key,value] of Object.entries(selection))if(value!==null&&value!==undefined)from.set(key,String(value));
 const params=new URLSearchParams({page:`previews/${pagePath}`,from:from.toString()});
 return `/stores/${encodeURIComponent(clientId)}/renders/${encodeURIComponent(renderId)}?${params}`;
}
