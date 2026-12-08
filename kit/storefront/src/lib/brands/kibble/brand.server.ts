import {
	kibbleBrandConfig,
	kibbleCopyVariants,
	kibblePageManifest
} from 'aisles-core/reference/kibble';

import type { Brand } from '../types.js';
import { describeKibblePage, deriveKibbleLandingSignals, kibbleConsent, pageTypeOf } from './aisles.js';
import * as catalog from './catalog.js';
import { kibbleFixtureConnector } from './connector.js';
import {
	KIBBLE_DEMO_ACCOUNT_COOKIE,
	KIBBLE_DEMO_ACCOUNT_COOKIE_VALUE,
	kibbleDemoAccount,
	kibbleDemoCustomerId,
	kibblePageCacheSegment
} from './demo-account.js';

export const kibbleBrand: Brand & {
	kit: { manifest: typeof kibblePageManifest; copyVariants: typeof kibbleCopyVariants };
} = {
	id: 'kibble',
	clientId: 'kibble-and-co',
	brandConfig: kibbleBrandConfig,
	consent: kibbleConsent,
	pageTypeOf,
	deriveLandingSignals: deriveKibbleLandingSignals,
	describePage: describeKibblePage,
	catalog,
	connector: kibbleFixtureConnector,
	shopify: { domainEnv: 'SHOPIFY_STORE_DOMAIN', storefrontTokenEnv: 'SHOPIFY_STOREFRONT_PRIVATE_TOKEN' },
	demoAccount: {
		cookie: KIBBLE_DEMO_ACCOUNT_COOKIE,
		cookieValue: KIBBLE_DEMO_ACCOUNT_COOKIE_VALUE,
		account: kibbleDemoAccount,
		customerId: kibbleDemoCustomerId,
		cacheSegment: kibblePageCacheSegment
	},
	env: {
		edgeUrl: 'AISLES_EDGE_URL', keyId: 'AISLES_KEY_ID', signingSecret: 'AISLES_SIGNING_SECRET',
		assignmentSalt: 'AISLES_ASSIGNMENT_SALT', syntheticKeyId: 'AISLES_SYNTHETIC_KEY_ID',
		syntheticSecret: 'AISLES_SYNTHETIC_SECRET', simulatedKeyId: 'AISLES_SIMULATED_KEY_ID',
		simulatedSecret: 'AISLES_SIMULATED_SECRET', traitsToken: 'AISLES_TRAITS_TOKEN'
	},
	kit: { manifest: kibblePageManifest, copyVariants: kibbleCopyVariants }
};
