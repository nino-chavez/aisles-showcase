import { describe, expect, it } from 'vitest';

import { compilePolicy, type PolicyIssueRule } from '../../src/compile/policy.js';
import { BrandConfigSchema } from '../../src/contracts/brand-config.js';

const allCapabilities = [
  'choose_candidate',
  'choose_copy_variant',
  'order_products',
  'toggle_zone',
  'order_zones',
];

function syntheticInput() {
  return {
    manifest: {
      clientId: 'synthetic-client',
      manifestVersion: 'manifest-synthetic-1',
      routeManifest: [],
      pageTypes: [
        {
          id: 'landing',
          freedom: 'wide',
          zones: [
            {
              id: 'hero',
              freedom: 'wide',
              default: 'hero-a',
              candidates: ['hero-a', 'hero-b', 'hero-c'],
              copySlots: [{ id: 'headline', default: 'headline-long' }],
            },
            {
              id: 'rail',
              freedom: 'narrow',
              default: 'rail-a',
              candidates: ['rail-a'],
            },
          ],
        },
        { id: 'checkout', freedom: 'fixed', zones: [] },
      ],
      components: {
        block: {
          id: 'block',
          component: 'SyntheticBlock',
          props: {},
          tags: [],
          accessibility: { checkedAt: '2026-09-26', result: 'pass' },
        },
      },
      candidates: {
        'hero-a': {
          id: 'hero-a',
          component: 'block',
          bind: { title: { copySlot: 'headline' } },
          tags: [],
          description: 'Synthetic first hero',
        },
        'hero-b': {
          id: 'hero-b',
          component: 'block',
          bind: {
            title: { copySlot: 'headline' },
            eyebrow: { copyVariant: 'headline-short' },
          },
          tags: [],
          description: 'Synthetic second hero',
        },
        'hero-c': {
          id: 'hero-c',
          component: 'block',
          bind: { title: { copySlot: 'headline' } },
          tags: [],
          description: 'Synthetic third hero',
        },
        'rail-a': {
          id: 'rail-a',
          component: 'block',
          bind: { enabled: { value: true } },
          tags: [],
          description: 'Synthetic rail',
        },
      },
      commerceFields: [],
    },
    copyVariants: [
      {
        id: 'headline-long',
        clientId: 'synthetic-client',
        slot: { pageType: 'landing', zoneId: 'hero', slotId: 'headline' },
        locale: 'en-US',
        text: 'Synthetic long headline',
        tags: [],
        dependsOn: [],
        status: 'approved',
        drafted: { by: 'synthetic-operator', at: '2026-09-26' },
        approval: { by: 'synthetic-merchant', at: '2026-09-26', reviewBy: '2026-12-31' },
      },
      {
        id: 'headline-short',
        clientId: 'synthetic-client',
        slot: { pageType: 'landing', zoneId: 'hero', slotId: 'headline' },
        locale: 'en-US',
        text: 'Synthetic short headline',
        tags: [],
        dependsOn: [],
        status: 'approved',
        drafted: { by: 'synthetic-operator', at: '2026-09-26' },
        approval: { by: 'synthetic-merchant', at: '2026-09-26', reviewBy: '2026-12-31' },
      },
      {
        id: 'rail-label',
        clientId: 'synthetic-client',
        slot: { pageType: 'landing', zoneId: 'rail', slotId: 'label' },
        locale: 'en-US',
        text: 'Synthetic rail label',
        tags: [],
        dependsOn: [],
        status: 'approved',
        drafted: { by: 'synthetic-operator', at: '2026-09-26' },
        approval: { by: 'synthetic-merchant', at: '2026-09-26', reviewBy: '2026-12-31' },
      },
    ],
    brandConfig: {
      clientId: 'synthetic-client',
      configVersion: 'config-synthetic-1',
      intentStates: [
        { id: 'focused', label: 'Focused', testSentence: 'Synthetic focused session' },
        { id: 'browsing', label: 'Browsing', testSentence: 'Synthetic browsing session' },
      ],
      unclearBelow: 0.5,
      signals: [],
      cueSets: [],
      landing: {
        timeZone: 'UTC', routes: [], referrerClasses: [],
        utmAllow: { source: [], medium: [], campaign: [] }, searchCategories: [],
      },
      barredTags: { focused: [], browsing: [] },
      policy: {
        agencyMaximum: { freedom: 'wide', capabilities: [...allCapabilities] },
        client: { freedom: 'wide', capabilities: [...allCapabilities] },
        pageTypes: {
          landing: { freedom: 'wide', capabilities: [...allCapabilities] },
          checkout: { freedom: 'fixed', capabilities: [] },
        },
        zones: {
          'landing.hero': {
            freedom: 'medium',
            capabilities: ['choose_candidate', 'choose_copy_variant'],
            allowed: ['hero-a', 'hero-b'],
          },
          'landing.rail': {
            freedom: 'narrow',
            capabilities: ['choose_candidate'],
          },
        },
        byState: {
          'landing.hero': {
            focused: {
              allowed: ['hero-b'],
              copy: { headline: ['headline-short'] },
            },
            browsing: { allowed: [] },
          },
        },
      },
      consent: { required: false, source: { kind: 'cookie' } },
      measurement: {
        holdoutShare: 0.1,
        saltRef: 'synthetic-salt',
        conversionWindowDays: 7,
        refundWindowDays: 30,
        horizon: '2026-12-31',
        plannedZoneTests: 0,
      },
      policies: [],
    },
  };
}

function expectRule(result: ReturnType<typeof compilePolicy>, rule: PolicyIssueRule): void {
  expect(result.ok).toBe(false);
  expect(result.policies).toEqual([]);
  expect(result.issues).toEqual(expect.arrayContaining([expect.objectContaining({ rule })]));
}

describe('compilePolicy', () => {
  it('compiles one fully valid synthetic policy hierarchy', () => {
    const result = compilePolicy(syntheticInput());

    expect(result).toEqual({
      ok: true,
      issues: [],
      policies: [
        {
          pageTypeId: 'landing',
          zoneId: 'hero',
          freedom: 'medium',
          capabilities: ['choose_candidate', 'choose_copy_variant'],
          allowedCandidates: ['hero-a', 'hero-b'],
          allowedCopyVariants: { headline: ['headline-long', 'headline-short'] },
          pinned: false,
          pinnedCopySlots: { headline: false },
          builtFrom: { manifestVersion: 'manifest-synthetic-1', configVersion: 'config-synthetic-1' },
        },
        {
          pageTypeId: 'landing',
          zoneId: 'hero',
          stateId: 'focused',
          freedom: 'medium',
          capabilities: ['choose_candidate', 'choose_copy_variant'],
          allowedCandidates: ['hero-b'],
          allowedCopyVariants: { headline: ['headline-short'] },
          pinned: true,
          pinnedCopySlots: { headline: true },
          builtFrom: { manifestVersion: 'manifest-synthetic-1', configVersion: 'config-synthetic-1' },
        },
        {
          pageTypeId: 'landing',
          zoneId: 'hero',
          stateId: 'browsing',
          freedom: 'medium',
          capabilities: ['choose_candidate', 'choose_copy_variant'],
          allowedCandidates: [],
          allowedCopyVariants: { headline: ['headline-long', 'headline-short'] },
          pinned: false,
          pinnedCopySlots: { headline: false },
          builtFrom: { manifestVersion: 'manifest-synthetic-1', configVersion: 'config-synthetic-1' },
        },
        {
          pageTypeId: 'landing',
          zoneId: 'rail',
          freedom: 'narrow',
          capabilities: ['choose_candidate'],
          allowedCandidates: ['rail-a'],
          allowedCopyVariants: {},
          pinned: true,
          pinnedCopySlots: {},
          builtFrom: { manifestVersion: 'manifest-synthetic-1', configVersion: 'config-synthetic-1' },
        },
      ],
    });
  });

  it('removes inherited wide-only capabilities from a non-wide page', () => {
    const input = syntheticInput();
    (input.brandConfig.policy.pageTypes as Record<string, { freedom: string; capabilities?: string[] }>).landing = { freedom: 'medium' };
    delete (input.brandConfig.policy.zones['landing.hero']! as { capabilities?: string[] }).capabilities;

    const result = compilePolicy(input);

    expect(result.ok).toBe(true);
    expect(result.policies.filter((policy) => policy.pageTypeId === 'landing')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          capabilities: ['choose_candidate', 'choose_copy_variant', 'order_products'],
        }),
      ]),
    );
  });

  it('parses both inputs and returns schema issues without throwing on data', () => {
    expect(() => compilePolicy({ manifest: null, brandConfig: [], copyVariants: null })).not.toThrow();
    expectRule(compilePolicy({ manifest: null, brandConfig: [], copyVariants: null }), 'schema');
  });

  it('parses copy variants with the increment one schema', () => {
    const input = syntheticInput();
    (input.copyVariants[0] as any).approval = null;

    expectRule(compilePolicy(input), 'schema');
  });

  it('rejects a state copy variant owned by another zone', () => {
    const input = syntheticInput();
    input.copyVariants[2]!.slot.slotId = 'headline';
    input.brandConfig.policy.byState['landing.hero']!.focused!.copy!.headline = ['rail-label'];

    expectRule(compilePolicy(input), 'narrow_only');
  });

  it('rejects a state copy variant owned by another slot in the same zone', () => {
    // Synthetic input: hero gains an eyebrow slot whose approved variant is then listed under headline.
    const input = syntheticInput();
    input.manifest.pageTypes[0]!.zones[0]!.copySlots!.push({ id: 'eyebrow', default: 'hero-eyebrow' });
    input.copyVariants.push({ ...input.copyVariants[0]!, id: 'hero-eyebrow', slot: { pageType: 'landing', zoneId: 'hero', slotId: 'eyebrow' } });
    input.brandConfig.policy.byState['landing.hero']!.focused!.copy!.headline = ['hero-eyebrow'];

    expectRule(compilePolicy(input), 'narrow_only');
  });

  it('rejects a manifest copy default owned by another slot', () => {
    const input = syntheticInput();
    input.manifest.pageTypes[0]!.zones[0]!.copySlots![0]!.default = 'rail-label';

    expectRule(compilePolicy(input), 'narrow_only');
  });

  it('rejects a candidate known globally but outside its manifest zone', () => {
    const input = syntheticInput();
    input.brandConfig.policy.zones['landing.hero']!.allowed = ['hero-a', 'rail-a'];
    delete (input.brandConfig.policy.byState as Record<string, unknown>)['landing.hero'];

    expectRule(compilePolicy(input), 'narrow_only');
  });

  it('rejects client capabilities above the agency maximum', () => {
    const input = syntheticInput();
    input.brandConfig.policy.agencyMaximum.capabilities = ['choose_candidate'];

    expectRule(compilePolicy(input), 'narrow_only');
  });

  it('rejects page freedom above the client maximum', () => {
    const input = syntheticInput();
    input.brandConfig.policy.client.freedom = 'medium';

    expectRule(compilePolicy(input), 'narrow_only');
  });

  it.each([
    ['page', (input: ReturnType<typeof syntheticInput>) => {
      input.manifest.pageTypes[0]!.freedom = 'medium';
      input.manifest.pageTypes[0]!.zones[0]!.freedom = 'medium';
    }],
    ['zone', (input: ReturnType<typeof syntheticInput>) => {
      input.manifest.pageTypes[0]!.zones[0]!.freedom = 'narrow';
    }],
  ])('rejects a %s policy above its manifest ceiling', (_name, mutate) => {
    const input = syntheticInput();
    mutate(input);

    expectRule(compilePolicy(input), 'narrow_only');
  });

  it('returns a narrow-only issue when a zone freedom exceeds its page policy', () => {
    const input = syntheticInput();
    input.brandConfig.policy.pageTypes.landing = {
      freedom: 'narrow', capabilities: ['choose_candidate'],
    };
    input.brandConfig.policy.zones['landing.hero'] = {
      freedom: 'wide', capabilities: ['choose_candidate'], allowed: ['hero-a', 'hero-b'],
    };

    expect(BrandConfigSchema.safeParse(input.brandConfig).success).toBe(false);
    expectRule(compilePolicy(input), 'narrow_only');
  });

  it('rejects a missing page policy', () => {
    const input = syntheticInput();
    delete (input.brandConfig.policy.pageTypes as Record<string, unknown>).landing;
    input.brandConfig.policy.zones = {} as typeof input.brandConfig.policy.zones;
    input.brandConfig.policy.byState = {} as typeof input.brandConfig.policy.byState;

    expectRule(compilePolicy(input), 'unknown_id');
  });

  it.each([
    ['checkout zones', (input: ReturnType<typeof syntheticInput>) => {
      input.manifest.pageTypes[1]!.zones = [{
        id: 'summary', freedom: 'fixed', default: 'rail-a', candidates: ['rail-a'],
      }];
    }],
    ['narrow page with two active zones', (input: ReturnType<typeof syntheticInput>) => {
      input.manifest.pageTypes[0]!.freedom = 'narrow';
      input.manifest.pageTypes[0]!.zones[0]!.freedom = 'narrow';
      input.brandConfig.policy.pageTypes.landing.freedom = 'narrow';
      input.brandConfig.policy.pageTypes.landing.capabilities = ['choose_candidate'];
      input.brandConfig.policy.zones['landing.hero']!.freedom = 'narrow';
      input.brandConfig.policy.zones['landing.hero']!.capabilities = ['choose_candidate'];
    }],
    ['wide-only capability on a medium page', (input: ReturnType<typeof syntheticInput>) => {
      input.brandConfig.policy.pageTypes.landing.freedom = 'medium';
      input.brandConfig.policy.pageTypes.landing.capabilities = ['choose_candidate', 'choose_copy_variant', 'order_zones'];
    }],
  ])('rejects the freedom rule: %s', (_name, mutate) => {
    const input = syntheticInput();
    mutate(input);
    expectRule(compilePolicy(input), 'freedom');
  });

  it('rejects a capability outside the five-value vocabulary', () => {
    const input = syntheticInput();
    input.brandConfig.policy.agencyMaximum.capabilities = ['unknown_capability'];
    input.brandConfig.policy.client.capabilities = ['unknown_capability'];

    expectRule(compilePolicy(input), 'capability');
  });

  it('compiles parent-approved capabilities on a fixed policy to no action', () => {
    const input = syntheticInput();
    input.brandConfig.policy.client.freedom = 'fixed';
    input.brandConfig.policy.pageTypes.landing.freedom = 'fixed';
    input.brandConfig.policy.pageTypes.landing.capabilities = [];
    input.brandConfig.policy.zones['landing.hero']!.freedom = 'fixed';
    input.brandConfig.policy.zones['landing.hero']!.capabilities = [];
    input.brandConfig.policy.zones['landing.rail']!.freedom = 'fixed';
    input.brandConfig.policy.zones['landing.rail']!.capabilities = [];

    const result = compilePolicy(input);
    expect(result.ok).toBe(true);
    expect(result.policies.every((policy) => policy.capabilities.length === 0)).toBe(true);
  });

  it('validates a fixed zone candidate list before compiling no action', () => {
    const input = syntheticInput();
    input.brandConfig.policy.zones['landing.hero']!.freedom = 'fixed';
    input.brandConfig.policy.zones['landing.hero']!.capabilities = [];
    input.brandConfig.policy.zones['landing.hero']!.allowed = ['rail-a'];
    delete (input.brandConfig.policy.byState as Record<string, unknown>)['landing.hero'];

    expectRule(compilePolicy(input), 'narrow_only');
  });

  it('validates a fixed zone state copy list before compiling no action', () => {
    const input = syntheticInput();
    input.brandConfig.policy.zones['landing.hero']!.freedom = 'fixed';
    input.brandConfig.policy.zones['landing.hero']!.capabilities = [];
    input.brandConfig.policy.byState['landing.hero']!.focused!.copy!.headline = ['rail-label'];

    expectRule(compilePolicy(input), 'narrow_only');
  });

  it('reports candidate and copy slot pins, including empty copy lists', () => {
    const input = syntheticInput();
    (input.brandConfig.policy.byState['landing.hero']!.browsing as { copy?: Record<string, string[]> }).copy = { headline: [] };
    const result = compilePolicy(input);
    expect(result.ok).toBe(true);
    expect(result.policies.find((policy) => policy.stateId === 'focused')).toMatchObject({
      allowedCandidates: ['hero-b'],
      pinned: true,
      pinnedCopySlots: { headline: true },
    });
    expect(result.policies.find((policy) => policy.stateId === 'browsing')).toMatchObject({
      allowedCandidates: [],
      allowedCopyVariants: { headline: [] },
      pinned: false,
      pinnedCopySlots: { headline: false },
    });
  });

  it.each([
    ['fixed zone', (input: ReturnType<typeof syntheticInput>) => {
      input.brandConfig.policy.zones['landing.hero']!.freedom = 'fixed';
      input.brandConfig.policy.zones['landing.hero']!.capabilities = [];
    }],
    ['fixed page', (input: ReturnType<typeof syntheticInput>) => {
      input.brandConfig.policy.pageTypes.landing.freedom = 'fixed';
      input.brandConfig.policy.pageTypes.landing.capabilities = [];
      input.brandConfig.policy.zones = {} as typeof input.brandConfig.policy.zones;
    }],
  ])('compiles a %s to no kit action', (_name, mutate) => {
    const input = syntheticInput();
    mutate(input);

    const result = compilePolicy(input);
    expect(result.ok).toBe(true);
    const fixedPolicies = result.policies.filter((policy) => policy.pageTypeId === 'landing' && policy.zoneId === 'hero');
    expect(fixedPolicies).toHaveLength(3);
    for (const policy of fixedPolicies) {
      expect(policy).toMatchObject({
        capabilities: [],
        allowedCandidates: [],
        allowedCopyVariants: {},
        pinned: false,
        pinnedCopySlots: {},
      });
    }
  });

  it.each([
    ['page type', (input: ReturnType<typeof syntheticInput>) => {
      (input.brandConfig.policy.pageTypes as Record<string, unknown>).missing = { freedom: 'fixed', capabilities: [] };
    }],
    ['zone', (input: ReturnType<typeof syntheticInput>) => {
      (input.brandConfig.policy.zones as Record<string, unknown>)['landing.missing'] = {};
    }],
    ['candidate', (input: ReturnType<typeof syntheticInput>) => {
      input.brandConfig.policy.zones['landing.hero']!.allowed = ['missing'];
    }],
    ['copy slot', (input: ReturnType<typeof syntheticInput>) => {
      (input.brandConfig.policy.byState['landing.hero']!.focused!.copy as Record<string, string[]>).missing = ['headline-short'];
    }],
    ['copy variant', (input: ReturnType<typeof syntheticInput>) => {
      input.brandConfig.policy.byState['landing.hero']!.focused!.copy!.headline = ['missing'];
    }],
    ['intent state', (input: ReturnType<typeof syntheticInput>) => {
      (input.brandConfig.policy.byState['landing.hero'] as Record<string, unknown>).missing = { allowed: ['hero-a'] };
    }],
  ])('rejects an unknown %s ID', (_name, mutate) => {
    const input = syntheticInput();
    mutate(input);
    expectRule(compilePolicy(input), 'unknown_id');
  });

  it('rejects inputs belonging to different clients', () => {
    const input = syntheticInput();
    input.brandConfig.clientId = 'other-synthetic-client';
    expectRule(compilePolicy(input), 'client_mismatch');
  });

  it('returns schema issues for duplicate page and state IDs now rejected at parse time', () => {
    const input = syntheticInput();
    input.manifest.pageTypes.push({ ...input.manifest.pageTypes[1]! });
    input.brandConfig.intentStates.push({ ...input.brandConfig.intentStates[0]! });
    expectRule(compilePolicy(input), 'schema');
  });
});
