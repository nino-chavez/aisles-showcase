// Seeds a selected synthetic catalog by handle. Fixture SVG art is not uploaded:
// Shopify product media does not accept SVG and the storefront serves its own art.
import { readFileSync } from 'node:fs';
import { brandFromEnvironment, buildOpenhourB2bPlan, catalogPathByBrand, productToShopifyInput, titleOf, type SyntheticCatalog } from './seed-shopify-lib';

const API = '2026-07';
const brand = brandFromEnvironment();
const { SHOP, SEED_CLIENT_ID, SEED_CLIENT_SECRET } = process.env;
if (!SHOP || !SEED_CLIENT_ID || !SEED_CLIENT_SECRET) throw new Error('SHOP, SEED_CLIENT_ID and SEED_CLIENT_SECRET are required');
const catalog = JSON.parse(readFileSync(new URL(`../${catalogPathByBrand[brand]}`, import.meta.url), 'utf8')) as SyntheticCatalog;
if (catalog.synthetic !== true) throw new Error('refusing to seed a catalog not marked synthetic');

const auth = await fetch(`https://${SHOP}/admin/oauth/access_token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'client_credentials', client_id: SEED_CLIENT_ID, client_secret: SEED_CLIENT_SECRET }) });
const { access_token: token } = await auth.json() as { access_token?: string };
if (!token) throw new Error(`token exchange failed: HTTP ${auth.status}`);
async function admin<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
	const response = await fetch(`https://${SHOP}/admin/api/${API}/graphql.json`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token! }, body: JSON.stringify({ query, variables }) });
	const body = await response.json() as { data?: T; errors?: { message: string }[] };
	if (body.errors?.length || !body.data) throw new Error(`Admin API: ${JSON.stringify(body.errors ?? response.status)}`);
	return body.data;
}
function noErrors(result: { userErrors: { message: string }[] }, what: string) { if (result.userErrors.length) throw new Error(`${what}: ${JSON.stringify(result.userErrors)}`); }
const summary: Record<string, { created: number; existing: number }> = {};
function count(kind: string, existed: boolean) { const entry = summary[kind] ??= { created: 0, existing: 0 }; entry[existed ? 'existing' : 'created']++; }

const { publications } = await admin<{ publications: { nodes: { id: string; name: string }[] } }>('{ publications(first: 20) { nodes { id name } } }');
const headless = publications.nodes.find((item) => /headless/i.test(item.name));
if (!headless) throw new Error('no Headless publication');
const { locations } = await admin<{ locations: { nodes: { id: string }[] } }>('{ locations(first: 1) { nodes { id } } }');
const inventoryLocationId = locations.nodes[0]?.id;
if (!inventoryLocationId) throw new Error('the store has no location');

const productIds = new Map<string, string>();
for (const product of catalog.products) {
	const prior = await admin<{ productByIdentifier: { id: string } | null }>('query($handle: String!) { productByIdentifier(identifier: { handle: $handle }) { id } }', { handle: product.slug });
	count('products', Boolean(prior.productByIdentifier));
	const seeded = await admin<{ productSet: { product: { id: string } | null; userErrors: { message: string }[] } }>('mutation($identifier: ProductSetIdentifiers, $input: ProductSetInput!) { productSet(identifier: $identifier, input: $input, synchronous: true) { product { id } userErrors { message } } }', { identifier: { handle: product.slug }, input: productToShopifyInput(brand, product, inventoryLocationId) });
	noErrors(seeded.productSet, `productSet ${product.slug}`); productIds.set(product.slug, seeded.productSet.product!.id);
}
const collectionIds: string[] = [];
for (const category of new Set(catalog.products.map((product) => product.category))) {
	const prior = await admin<{ collectionByIdentifier: { id: string } | null }>('query($handle: String!) { collectionByIdentifier(identifier: { handle: $handle }) { id } }', { handle: category });
	let id = prior.collectionByIdentifier?.id; count('collections', Boolean(id));
	if (!id) { const created = await admin<{ collectionCreate: { collection: { id: string } | null; userErrors: { message: string }[] } }>('mutation($input: CollectionInput!) { collectionCreate(input: $input) { collection { id } userErrors { message } } }', { input: { handle: category, title: titleOf(category) } }); noErrors(created.collectionCreate, `collectionCreate ${category}`); id = created.collectionCreate.collection!.id; }
	const members = catalog.products.filter((product) => product.category === category).map((product) => productIds.get(product.slug)!);
	const added = await admin<{ collectionAddProductsV2: { userErrors: { message: string }[] } }>('mutation($id: ID!, $productIds: [ID!]!) { collectionAddProductsV2(id: $id, productIds: $productIds) { userErrors { message } } }', { id, productIds: members }); noErrors(added.collectionAddProductsV2, `collectionAddProductsV2 ${category}`); collectionIds.push(id);
}
for (const id of [...productIds.values(), ...collectionIds]) { const published = await admin<{ publishablePublish: { userErrors: { message: string }[] } }>('mutation($id: ID!, $input: [PublicationInput!]!) { publishablePublish(id: $id, input: $input) { userErrors { message } } }', { id, input: [{ publicationId: headless.id }] }); noErrors(published.publishablePublish, `publishablePublish ${id}`); }

type CompanyLocation = { id: string; externalId: string | null; buyerExperienceConfiguration: { paymentTermsTemplate: { id: string } | null } | null; roleAssignments: { nodes: { companyContact: { id: string } }[] } };
type Company = { id: string; externalId: string | null; contacts: { nodes: { id: string; customer: { id: string } }[] }; locations: { nodes: CompanyLocation[] } };
const locationFields = 'id externalId buyerExperienceConfiguration { paymentTermsTemplate { id } } roleAssignments(first: 20) { nodes { companyContact { id } } }';
const companyFields = `id externalId contacts(first: 20) { nodes { id customer { id } } } locations(first: 20) { nodes { ${locationFields} } }`;
const companyQuery = `query($query: String!) { companies(first: 10, query: $query) { nodes { ${companyFields} } } }`;

if (brand === 'openhour') await seedOpenhourB2b();
console.log(JSON.stringify({ brand, ...summary, published: productIds.size + collectionIds.length, publishedTo: headless.name }));

async function seedOpenhourB2b() {
	const plan = buildOpenhourB2bPlan();
	const terms = await admin<{ paymentTermsTemplates: { id: string; paymentTermsType: string; dueInDays: number | null }[] }>('{ paymentTermsTemplates { id paymentTermsType dueInDays } }');
	const net30Id = terms.paymentTermsTemplates.find((item) => item.paymentTermsType === 'NET' && item.dueInDays === 30)?.id;
	if (!net30Id) throw new Error('the store has no Net 30 payment terms template');
	const contractLocationIds: string[] = [];
	for (const item of plan.companies) {
		const found = await admin<{ companies: { nodes: Company[] } }>(companyQuery, { query: `external_id:${item.externalId}` });
		let company = found.companies.nodes.find((candidate) => candidate.externalId === item.externalId); count('companies', Boolean(company));
		if (!company) { const created = await admin<{ companyCreate: { company: Company | null; userErrors: { message: string }[] } }>(`mutation($input: CompanyCreateInput!) { companyCreate(input: $input) { company { ${companyFields} } userErrors { message } } }`, { input: { company: { name: item.name, externalId: item.externalId, note: 'Synthetic Openhour B2B sample account.' } } }); noErrors(created.companyCreate, `companyCreate ${item.externalId}`); company = created.companyCreate.company!; }
		// Contact roles belong to each company in the Admin API (Company.contactRoles), not to the store.
		const roles = await admin<{ company: { contactRoles: { nodes: { id: string; name: string }[] } } }>('query($id: ID!) { company(id: $id) { contactRoles(first: 10) { nodes { id name } } } }', { id: company.id });
		const roleId = (roles.company.contactRoles.nodes.find((role) => /admin/i.test(role.name)) ?? roles.company.contactRoles.nodes[0])?.id;
		if (!roleId) throw new Error(`company ${item.externalId} has no contact role`);
		const customer = await admin<{ customers: { nodes: { id: string }[] } }>('query($query: String!) { customers(first: 1, query: $query) { nodes { id } } }', { query: `email:${item.contact.email}` });
		let customerId = customer.customers.nodes[0]?.id; count('customers', Boolean(customerId));
		if (!customerId) { const created = await admin<{ customerCreate: { customer: { id: string } | null; userErrors: { message: string }[] } }>('mutation($input: CustomerInput!) { customerCreate(input: $input) { customer { id } userErrors { message } } }', { input: { ...item.contact, tags: ['synthetic', 'openhour-b2b'] } }); noErrors(created.customerCreate, `customerCreate ${item.contact.email}`); customerId = created.customerCreate.customer!.id; }
		let contact = company.contacts.nodes.find((candidate) => candidate.customer.id === customerId); count('contacts', Boolean(contact));
		if (!contact) { const assigned = await admin<{ companyAssignCustomerAsContact: { companyContact: { id: string } | null; userErrors: { message: string }[] } }>('mutation($companyId: ID!, $customerId: ID!) { companyAssignCustomerAsContact(companyId: $companyId, customerId: $customerId) { companyContact { id } userErrors { message } } }', { companyId: company.id, customerId }); noErrors(assigned.companyAssignCustomerAsContact, `companyAssignCustomerAsContact ${item.contact.email}`); contact = { id: assigned.companyAssignCustomerAsContact.companyContact!.id, customer: { id: customerId } }; }
		for (const locationPlan of item.locations) {
			let location = company.locations.nodes.find((candidate) => candidate.externalId === locationPlan.externalId); count('companyLocations', Boolean(location)); if (locationPlan.contractPricing) count('contractPricingLocations', Boolean(location));
			if (!location) { const created = await admin<{ companyLocationCreate: { companyLocation: CompanyLocation | null; userErrors: { message: string }[] } }>(`mutation($companyId: ID!, $input: CompanyLocationInput!) { companyLocationCreate(companyId: $companyId, input: $input) { companyLocation { ${locationFields} } userErrors { message } } }`, { companyId: company.id, input: { externalId: locationPlan.externalId, name: locationPlan.name, note: 'Synthetic Openhour B2B sample location.', billingSameAsShipping: true, shippingAddress: locationPlan.address } }); noErrors(created.companyLocationCreate, `companyLocationCreate ${locationPlan.externalId}`); location = created.companyLocationCreate.companyLocation!; }
			if (!location.roleAssignments.nodes.some((assignment) => assignment.companyContact.id === contact.id)) { const assigned = await admin<{ companyContactAssignRole: { userErrors: { message: string }[] } }>('mutation($companyContactId: ID!, $companyContactRoleId: ID!, $companyLocationId: ID!) { companyContactAssignRole(companyContactId: $companyContactId, companyContactRoleId: $companyContactRoleId, companyLocationId: $companyLocationId) { userErrors { message } } }', { companyContactId: contact.id, companyContactRoleId: roleId, companyLocationId: location.id }); noErrors(assigned.companyContactAssignRole, `companyContactAssignRole ${locationPlan.externalId}`); }
			const wanted = locationPlan.paymentTerms === 'NET_30' ? net30Id : null;
			if (location.buyerExperienceConfiguration?.paymentTermsTemplate?.id !== wanted) { const updated = await admin<{ companyLocationUpdate: { userErrors: { message: string }[] } }>('mutation($companyLocationId: ID!, $input: CompanyLocationUpdateInput!) { companyLocationUpdate(companyLocationId: $companyLocationId, input: $input) { userErrors { message } } }', { companyLocationId: location.id, input: { buyerExperienceConfiguration: { paymentTermsTemplateId: wanted } } }); noErrors(updated.companyLocationUpdate, `companyLocationUpdate ${locationPlan.externalId}`); }
			if (locationPlan.contractPricing) contractLocationIds.push(location.id);
		}
	}
	const catalogs = await admin<{ catalogs: { nodes: { id: string; title: string; priceList: { id: string } | null }[] } }>('{ catalogs(first: 100) { nodes { id title priceList { id } } } }');
	let b2bCatalogId = catalogs.catalogs.nodes.find((item) => item.title === plan.catalog.title)?.id; count('b2bCatalogs', Boolean(b2bCatalogId));
	if (!b2bCatalogId) { const lists = await admin<{ priceLists: { nodes: { id: string; name: string }[] } }>('{ priceLists(first: 100) { nodes { id name } } }'); let priceListId = lists.priceLists.nodes.find((item) => item.name === plan.catalog.priceListName)?.id; count('priceLists', Boolean(priceListId)); if (!priceListId) { const created = await admin<{ priceListCreate: { priceList: { id: string } | null; userErrors: { message: string }[] } }>('mutation($input: PriceListCreateInput!) { priceListCreate(input: $input) { priceList { id } userErrors { message } } }', { input: { name: plan.catalog.priceListName, currency: 'USD', parent: { adjustment: { type: 'PERCENTAGE_DECREASE', value: 10 } } } }); noErrors(created.priceListCreate, 'priceListCreate'); priceListId = created.priceListCreate.priceList!.id; } const created = await admin<{ catalogCreate: { catalog: { id: string } | null; userErrors: { message: string }[] } }>('mutation($input: CatalogCreateInput!) { catalogCreate(input: $input) { catalog { id } userErrors { message } } }', { input: { title: plan.catalog.title, status: 'ACTIVE', priceListId, context: { companyLocationIds: contractLocationIds } } }); noErrors(created.catalogCreate, 'catalogCreate'); b2bCatalogId = created.catalogCreate.catalog!.id; }
	else { const updated = await admin<{ catalogContextUpdate: { userErrors: { message: string }[] } }>('mutation($catalogId: ID!, $contextsToAdd: CatalogContextInput!) { catalogContextUpdate(catalogId: $catalogId, contextsToAdd: $contextsToAdd) { userErrors { message } } }', { catalogId: b2bCatalogId, contextsToAdd: { companyLocationIds: contractLocationIds } }); noErrors(updated.catalogContextUpdate, 'catalogContextUpdate'); }
}
