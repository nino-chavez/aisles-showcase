import { getContext } from 'svelte';

export const zoneAnchorKey = Symbol('aisles-zone-anchor');

export function zoneAnchor(): string {
	return getContext<string>(zoneAnchorKey);
}
