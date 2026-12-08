import { bagCount } from '$lib/server/bag.js';

export const load = ({ cookies, locals, url }) => {
	const brand = locals.brand;
	const decision = locals.aisles;
	const demoAccount = brand.demoAccount.account(cookies.get(brand.demoAccount.cookie));
	return {
		brand: brand.id,
		categories: brand.catalog.categories(),
		bagCount: bagCount(cookies),
		pageType: brand.pageTypeOf(url),
		consentAllows: brand.consent(new Request(url)),
		demoAccount,
		customerAccount: locals.customerAccount ?? { configured: false, signedIn: false, hasCompanyLocation: false },
		cacheSegment: brand.demoAccount.cacheSegment(decision?.segment ?? 'default', demoAccount),
		renderReport: locals.aislesReport,
		aisles: decision
			? {
					segment: decision.segment,
					group: decision.group,
					state: decision.state,
					pageType: decision.pageType,
					arms: decision.arms,
					defaultBecause: decision.defaultBecause,
					adapterError: decision.adapterError,
					pointer: decision.pointer,
					table: decision.table
				}
			: null
	};
};
