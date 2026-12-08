import type { ApprovedCopySet, PageManifest, BrandConfig } from 'aisles-core/drafts';

export interface DraftLabels {
	page(pageTypeId: string): string;
	state(stateId: string): string;
	zone(pageTypeId: string, zoneId: string): string;
	option(optionId: string): string;
	copy(copyId: string): string;
	slot(slotId: string): string;
}

const title = (id: string): string => id.split('-').map((word) => word[0]?.toUpperCase() + word.slice(1)).join(' ');

const stateLabels: Record<string, string> = {
	deciding: 'Deciding',
	comparing: 'Comparing',
	hesitating: 'Hesitating',
	exploring: 'Exploring',
	unclear: "Unclear shoppers see today's page",
};

/**
 * Labels come from the immutable inputs stored with a table. Unknown identifiers deliberately
 * remain visible rather than borrowing a newer fixture's wording for a historical draft.
 */
export function labelsFromInputs(manifest: PageManifest, copySet: ApprovedCopySet, config?: BrandConfig): DraftLabels {
	const pages = new Map(manifest.pageTypes.map((page) => [page.id, page]));
	const candidates = manifest.candidates;
	const copy = new Map(copySet.variants.map((variant) => [variant.id, variant.text]));

	return {
		page: (id) => pages.has(id) ? `${pages.get(id)?.label ?? title(id)} page` : id,
		state: (id) => id === 'unclear' ? stateLabels.unclear : config?.intentStates.find(state => state.id === id)?.label ?? stateLabels[id] ?? title(id),
		zone: (pageId, zoneId) => {
			const zone = pages.get(pageId)?.zones.find((entry) => entry.id === zoneId);
			return zone?.label ?? zoneId;
		},
		option: (id) => id === 'none' ? 'Hidden for this shopper' : candidates[id]?.description.split(' Source:')[0]?.replace(/^The /, '').replace(/\.$/, '') ?? id,
		copy: (id) => copy.get(id) ?? id,
		slot: (id) => title(id),
	};
}
