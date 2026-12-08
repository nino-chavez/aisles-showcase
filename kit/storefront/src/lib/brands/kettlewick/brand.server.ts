import { kettlewickBrandConfig, kettlewickCopyVariants, kettlewickPageManifest } from 'aisles-core/reference/kettlewick';
import type { Brand } from '../types.js';
import { describeKettlewickPage, deriveKettlewickLandingSignals, kettlewickConsent, pageTypeOf } from './aisles.js';
import * as catalog from './catalog.js';
import { kettlewickFixtureConnector } from './connector.js';
import { KETTLEWICK_DEMO_ACCOUNT_COOKIE, KETTLEWICK_DEMO_ACCOUNT_COOKIE_VALUE, kettlewickDemoAccount, kettlewickDemoCustomerId, kettlewickPageCacheSegment } from './demo-account.js';

export const kettlewickBrand: Brand & { kit: { manifest: typeof kettlewickPageManifest; copyVariants: typeof kettlewickCopyVariants } } = {
	id: 'kettlewick', clientId: 'kettlewick', brandConfig: kettlewickBrandConfig, consent: kettlewickConsent, pageTypeOf, deriveLandingSignals: deriveKettlewickLandingSignals, describePage: describeKettlewickPage, catalog, connector: kettlewickFixtureConnector,
	shopify: { domainEnv: 'SHOPIFY_KETTLEWICK_STORE_DOMAIN', storefrontTokenEnv: 'SHOPIFY_KETTLEWICK_STOREFRONT_PRIVATE_TOKEN' },
	demoAccount: { cookie: KETTLEWICK_DEMO_ACCOUNT_COOKIE, cookieValue: KETTLEWICK_DEMO_ACCOUNT_COOKIE_VALUE, account: kettlewickDemoAccount, customerId: kettlewickDemoCustomerId, cacheSegment: kettlewickPageCacheSegment },
	env: { edgeUrl: 'AISLES_KETTLEWICK_EDGE_URL', keyId: 'AISLES_KETTLEWICK_KEY_ID', signingSecret: 'AISLES_KETTLEWICK_SIGNING_SECRET', assignmentSalt: 'AISLES_KETTLEWICK_ASSIGNMENT_SALT', syntheticKeyId: 'AISLES_KETTLEWICK_SYNTHETIC_KEY_ID', syntheticSecret: 'AISLES_KETTLEWICK_SYNTHETIC_SECRET', simulatedKeyId: 'AISLES_KETTLEWICK_SIMULATED_KEY_ID', simulatedSecret: 'AISLES_KETTLEWICK_SIMULATED_SECRET', traitsToken: 'AISLES_KETTLEWICK_TRAITS_TOKEN' },
	kit: { manifest: kettlewickPageManifest, copyVariants: kettlewickCopyVariants }
};
