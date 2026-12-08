import type { BrandConfig } from 'aisles-core';
import { kibbleBrandConfig } from 'aisles-core/reference/kibble';
import { kettlewickBrandConfig } from 'aisles-core/reference/kettlewick';
import { openhourBrandConfig } from 'aisles-core/reference/openhour';
import kibbleCatalogSource from '../../src/lib/brands/kibble/catalog/kibble.synthetic.json';
import kettlewickCatalogSource from '../../src/lib/brands/kettlewick/catalog/kettlewick.synthetic.json';
import openhourCatalogSource from '../../src/lib/brands/openhour/catalog/openhour.synthetic.json';

import type { Catalog, RestockingBehavior } from './model.js';

export type SimulatorBrand = 'kibble' | 'kettlewick' | 'openhour';

export interface SimulatedCompanyLocation {
	id: string;
	completedOrders: number;
	daysSinceLastOrder: number | '-';
	paymentTerms: 'prepaid' | 'net';
}

export interface SimulatorProfile {
	brand: SimulatorBrand;
	clientId: string;
	brandConfig: BrandConfig;
	traitBands: NonNullable<BrandConfig['traitBands']>;
	catalog: Catalog;
	dailyVolume: number;
	restocking?: RestockingBehavior;
	companyLocations?: readonly SimulatedCompanyLocation[];
}

function profile(
	brand: SimulatorBrand,
	clientId: string,
	brandConfig: BrandConfig,
	catalog: Catalog,
	dailyVolume: number,
	restocking?: RestockingBehavior,
	companyLocations?: readonly SimulatedCompanyLocation[],
): SimulatorProfile {
	if (!brandConfig.traitBands) throw new Error(`${brand} brand configuration has no traitBands; the simulated CDP cannot build its customers`);
	return {
		brand,
		clientId,
		brandConfig,
		traitBands: brandConfig.traitBands,
		catalog,
		dailyVolume,
		...(restocking ? { restocking } : {}),
		...(companyLocations ? { companyLocations } : {}),
	};
}

const openhourCompanyLocations = Array.from({ length: 60 }, (_, index): SimulatedCompanyLocation => {
	const locationNumber = index + 1;
	const completedOrders = locationNumber % 11 === 0 ? 0 : 1 + ((locationNumber * 17) % 40);
	return {
		id: `sim-openhour-location-${String(locationNumber).padStart(2, '0')}`,
		completedOrders,
		daysSinceLastOrder: completedOrders === 0 ? '-' : 1 + ((locationNumber * 29) % 365),
		paymentTerms: locationNumber % 4 === 0 ? 'prepaid' : 'net',
	};
});

function stableCustomerHash(customerId: string): number {
	let hash = 2_166_136_261;
	for (let index = 0; index < customerId.length; index += 1) {
		hash ^= customerId.charCodeAt(index);
		hash = Math.imul(hash, 16_777_619);
	}
	return hash >>> 0;
}

export function companyLocationForCustomer(profile: SimulatorProfile, customerId: string): SimulatedCompanyLocation | null {
	if (profile.companyLocations === undefined) return null;
	return profile.companyLocations[stableCustomerHash(customerId) % profile.companyLocations.length]!;
}

const profiles: Record<SimulatorBrand, SimulatorProfile> = {
	kibble: profile('kibble', 'kibble-and-co', kibbleBrandConfig, { products: kibbleCatalogSource.products }, 5_000, {
		dueWithinDays: 7,
		selectionShare: 0.75,
		emailShare: 0.50,
		categoryFirstShare: 0.50,
		routineCampaign: 'routine',
	}),
	kettlewick: profile('kettlewick', 'kettlewick', kettlewickBrandConfig, { products: kettlewickCatalogSource.products }, 2_000),
	openhour: profile('openhour', 'openhour', openhourBrandConfig, { products: openhourCatalogSource.products }, 2_000, undefined, openhourCompanyLocations),
};

export function getSimulatorProfile(brand: string | undefined): SimulatorProfile {
	if (brand === undefined || !Object.hasOwn(profiles, brand)) throw new Error(`BRAND must be one of ${Object.keys(profiles).join(', ')}`);
	return profiles[brand as SimulatorBrand];
}
