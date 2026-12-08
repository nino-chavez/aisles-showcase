import { describe, expect, it } from 'vitest';

import { validateDraftTable, type StructuralValidationRule } from '../../src/validation/structural.js';

function validSyntheticInputs() {
  return {
    asOf: '2026-10-01',
    manifest: {
      clientId: 'synthetic-client',
      manifestVersion: '1',
      routeManifest: [],
      pageTypes: [
        {
          id: 'home',
          freedom: 'wide',
          zones: [
            { id: 'hero', freedom: 'wide', default: 'hero-default', candidates: ['hero-default', 'hero-alt', 'shared-card'], copySlots: [{ id: 'headline', default: 'headline-safe' }] },
            { id: 'support', freedom: 'medium', default: 'support-default', candidates: ['support-default', 'support-alt', 'shared-card'] },
            { id: 'promo', freedom: 'medium', default: 'promo-default', candidates: ['promo-default'] },
          ],
          requiredZones: ['hero'],
          maxZones: 2,
          requires: [['hero-alt', 'support-alt']],
          excludes: [['hero-alt', 'promo-default']],
        },
      ],
      components: {
        card: {
          id: 'card',
          component: 'SyntheticCard',
          props: {},
          tags: [],
          accessibility: { checkedAt: '2026-09-26T00:00:00Z', result: 'pass' },
        },
      },
      candidates: Object.fromEntries(
        ['hero-default', 'hero-alt', 'shared-card', 'support-default', 'support-alt', 'promo-default'].map((id) => [
          id,
          { id, component: 'card', bind: {}, tags: [], description: `Synthetic candidate ${id}.` },
        ]),
      ),
      commerceFields: [],
    },
    brandConfig: {
      clientId: 'synthetic-client',
      configVersion: '1',
      intentStates: [{ id: 'unclear', label: 'Unclear', testSentence: 'A synthetic session is unclear when evidence is weak.', unclearRowIsDefault: true }],
      unclearBelow: 0.3,
      signals: [{ id: 'page', family: 'request', atLanding: true, values: ['home'], derivation: 'synthetic', meaning: 'Synthetic landing page.', owner: 'synthetic-owner', retentionDays: 7, consumer: 'synthetic-consumer', failureMeasure: 'Synthetic check.' }],
      cueSets: [],
      landing: {
        timeZone: 'UTC', routes: [], referrerClasses: [],
        utmAllow: { source: [], medium: [], campaign: [] }, searchCategories: [],
      },
      barredTags: { unclear: ['urgency', 'reassurance'] },
      policy: {
        agencyMaximum: { freedom: 'wide', capabilities: ['choose_candidate', 'choose_copy_variant', 'toggle_zone', 'order_zones'] },
        client: { freedom: 'wide', capabilities: ['choose_candidate', 'choose_copy_variant', 'toggle_zone', 'order_zones'] },
        pageTypes: { home: { freedom: 'wide', capabilities: ['choose_candidate', 'choose_copy_variant', 'toggle_zone', 'order_zones'] } },
      },
      consent: { required: false, source: { kind: 'cookie' } },
      measurement: { holdoutShare: 0.1, saltRef: 'synthetic-salt', conversionWindowDays: 14, refundWindowDays: 30, horizon: '2026-12-01', plannedZoneTests: 0 },
      policies: [],
    },
    copyVariants: [
      {
        id: 'headline-safe',
        clientId: 'synthetic-client',
        slot: { pageType: 'home', zoneId: 'hero', slotId: 'headline' },
        locale: 'en-US',
        text: 'Synthetic approved copy.',
        tags: [],
        dependsOn: [],
        status: 'approved',
        drafted: { by: 'synthetic-drafter', at: '2026-09-25' },
        approval: { by: 'synthetic-approver', at: '2026-09-26', reviewBy: '2026-10-02' },
      },
    ],
    table: {
      clientId: 'synthetic-client',
      tableVersion: '1',
      builtFrom: { manifestVersion: '1', configVersion: '1', catalogSnapshot: 'synthetic-catalog', provider: { id: 'synthetic-provider', version: '1' }, approvedCopySet: 'synthetic-copy' },
      review: null,
      rows: {
        home: {
          unclear: {
            zones: {
              hero: { offered: ['hero-default', 'hero-alt'], show: 'hero-default', copy: { headline: { offered: ['headline-safe'], show: 'headline-safe', pinned: true, reason: 'pinned' } }, reason: 'Synthetic choice.' },
              support: { offered: ['support-default', 'support-alt'], show: 'support-default', reason: 'Synthetic choice.' },
              promo: { offered: ['promo-default'], show: 'promo-default', pinned: true, reason: 'Pinned synthetic choice.' },
            },
            order: ['hero', 'support'],
          },
        },
      },
      productOrder: {},
      zoneTests: [
        { testId: 'support-choice', pageType: 'home', zoneId: 'support', treatmentByState: { unclear: 'support-alt' } },
      ],
    },
  };
}

function expectRule(inputs: ReturnType<typeof validSyntheticInputs>, rule: StructuralValidationRule) {
  const result = validateDraftTable(inputs);

  expect(result.ok).toBe(false);
  expect(result.issues).toContainEqual(expect.objectContaining({ rule }));
  return result;
}

function expectArmIssue(
  inputs: ReturnType<typeof validSyntheticInputs>,
  rule: StructuralValidationRule,
  arm: 'default' | 'treatment',
) {
  const result = expectRule(inputs, rule);
  const issue = result.issues.find((candidate) => candidate.rule === rule && candidate.message.includes(`${arm} arm`));

  expect(issue).toBeDefined();
  expect(issue?.path.slice(0, 3)).toEqual(['table', 'zoneTests', 0]);
}

function addOfferedUnshownVariant(inputs: any) {
  const variant = {
    ...structuredClone(inputs.copyVariants[0]),
    id: 'headline-offered',
  };
  inputs.copyVariants.push(variant);
  inputs.table.rows.home.unclear.zones.hero.copy.headline.offered.push(variant.id);
  return variant;
}

describe('validateDraftTable', () => {
  it('accepts a fully valid synthetic draft table', () => {
    expect(validateDraftTable(validSyntheticInputs())).toEqual({ ok: true, issues: [] });
  });

  it.each([
    ['table', (inputs: any) => { delete inputs.table.tableVersion; }],
    ['manifest', (inputs: any) => { delete inputs.manifest.manifestVersion; }],
    ['brandConfig', (inputs: any) => { delete inputs.brandConfig.configVersion; }],
    ['copyVariants', (inputs: any) => { inputs.copyVariants = [null]; }],
    ['asOf', (inputs: any) => { inputs.asOf = 'not-an-iso-date'; }],
  ])('returns a schema issue instead of throwing for invalid synthetic %s input', (inputName, invalidate) => {
    const inputs = validSyntheticInputs();
    invalidate(inputs);

    const result = expectRule(inputs, 'schema');
    expect(result.issues).toContainEqual(expect.objectContaining({ rule: 'schema', path: expect.arrayContaining([inputName]) }));
  });

  it('rejects a synthetic row whose page type is absent from the manifest', () => {
    const inputs: any = validSyntheticInputs();
    inputs.table.rows.unknown = inputs.table.rows.home;

    expect(expectRule(inputs, 'row-against-manifest').issues).toContainEqual(expect.objectContaining({
      rule: 'row-against-manifest',
      path: ['table', 'rows', 'unknown'],
    }));
  });

  it.each([
    ['zone absent from the manifest', (inputs: any) => { inputs.table.rows.home.unclear.zones.unknown = structuredClone(inputs.table.rows.home.unclear.zones.hero); }],
    ['offered candidate outside the manifest zone', (inputs: any) => { inputs.table.rows.home.unclear.zones.hero.offered.push('support-default'); }],
    ["'none' where the manifest zone has a candidate default", (inputs: any) => { inputs.table.rows.home.unclear.zones.hero.show = 'none'; }],
    ['order on a non-wide page', (inputs: any) => { inputs.manifest.pageTypes[0].freedom = 'medium'; inputs.manifest.pageTypes[0].zones[0].freedom = 'medium'; }],
    ['order naming a zone absent from the page type', (inputs: any) => { inputs.table.rows.home.unclear.order.push('unknown'); }],
  ])('rejects a synthetic row with %s', (_case, invalidate) => {
    const inputs = validSyntheticInputs();
    invalidate(inputs);

    expectRule(inputs, 'row-against-manifest');
  });

  it.each([
    ['a candidate outside the manifest zone', (inputs: any) => {
      inputs.table.rows.home.unclear.zones.hero.offered.push('support-default');
      inputs.table.rows.home.unclear.zones.hero.show = 'support-default';
    }],
    ['a candidate outside the row offered options', (inputs: any) => {
      inputs.table.rows.home.unclear.zones.hero.show = 'shared-card';
    }],
    ['a non-default candidate when no option was offered', (inputs: any) => {
      inputs.table.rows.home.unclear.zones.hero.offered = [];
      inputs.table.rows.home.unclear.zones.hero.show = 'hero-alt';
    }],
  ])('rejects a synthetic row whose show is %s', (_case, invalidate) => {
    const inputs = validSyntheticInputs();
    invalidate(inputs);

    expect(expectRule(inputs, 'row-against-manifest').issues).toContainEqual(expect.objectContaining({
      rule: 'row-against-manifest',
      path: ['table', 'rows', 'home', 'unclear', 'zones', 'hero', 'show'],
    }));
  });

  it('rejects none when a zone with a none default still offers a candidate', () => {
    const inputs: any = validSyntheticInputs();
    inputs.manifest.pageTypes[0].zones[2].default = 'none';
    inputs.table.rows.home.unclear.zones.promo = { offered: ['promo-default'], show: 'none', reason: 'Synthetic choice.' };

    expect(expectRule(inputs, 'row-against-manifest').issues).toContainEqual(expect.objectContaining({
      rule: 'row-against-manifest',
      path: ['table', 'rows', 'home', 'unclear', 'zones', 'promo', 'show'],
    }));
  });

  it('rejects a row missing a manifest zone when its page type has no zone test', () => {
    const inputs: any = validSyntheticInputs();
    inputs.table.zoneTests = [];
    delete inputs.table.rows.home.unclear.zones.promo;

    expect(expectRule(inputs, 'row-against-manifest').issues).toContainEqual(expect.objectContaining({
      rule: 'row-against-manifest',
      path: ['table', 'rows', 'home', 'unclear', 'zones', 'promo'],
    }));
  });

  it('reports one row issue for one invalid show value', () => {
    const inputs: any = validSyntheticInputs();
    inputs.table.rows.home.unclear.zones.hero.offered = [];
    inputs.table.rows.home.unclear.zones.hero.show = 'none';

    const result = expectRule(inputs, 'row-against-manifest');
    const showIssues = result.issues.filter((issue) => (
      issue.rule === 'row-against-manifest'
      && JSON.stringify(issue.path) === JSON.stringify(['table', 'rows', 'home', 'unclear', 'zones', 'hero', 'show'])
    ));
    expect(showIssues).toHaveLength(1);
  });

  it.each([
    ['an ordered zone with no row entry', (inputs: any) => {
      inputs.table.rows.home.unclear.order = ['hero', 'promo'];
      delete inputs.table.rows.home.unclear.zones.promo;
    }],
    ['a repeated ordered zone', (inputs: any) => {
      inputs.table.rows.home.unclear.order = ['hero', 'hero', 'support'];
    }],
  ])('rejects a synthetic wide row with %s', (_case, invalidate) => {
    const inputs = validSyntheticInputs();
    invalidate(inputs);

    const result = expectRule(inputs, 'row-against-manifest');
    expect(result.issues).toContainEqual(expect.objectContaining({
      rule: 'row-against-manifest',
      path: expect.arrayContaining(['order']),
    }));
    expect(result.issues).not.toContainEqual(expect.objectContaining({ rule: 'whole-page' }));
  });

  it('does not count an ordered zone with no row entry toward maxZones', () => {
    const inputs: any = validSyntheticInputs();
    inputs.manifest.pageTypes[0].maxZones = 1;
    inputs.table.rows.home.unclear.order = ['hero', 'promo'];
    delete inputs.table.rows.home.unclear.zones.promo;

    const result = expectRule(inputs, 'row-against-manifest');
    expect(result.issues).not.toContainEqual(expect.objectContaining({ rule: 'whole-page' }));
  });

  it('rejects a synthetic row state absent from brand config', () => {
    const inputs: any = validSyntheticInputs();
    inputs.table.rows.home.unknown = structuredClone(inputs.table.rows.home.unclear);

    expect(expectRule(inputs, 'row-against-config').issues).toContainEqual(expect.objectContaining({
      rule: 'row-against-config',
      path: ['table', 'rows', 'home', 'unknown'],
    }));
  });

  it('rejects a synthetic zone-test treatment state absent from brand config', () => {
    const inputs: any = validSyntheticInputs();
    inputs.table.rows.home.unknown = structuredClone(inputs.table.rows.home.unclear);
    inputs.table.zoneTests[0].treatmentByState = { unknown: 'support-alt' };

    expect(expectRule(inputs, 'row-against-config').issues).toContainEqual(expect.objectContaining({
      rule: 'row-against-config',
      path: ['table', 'zoneTests', 0, 'treatmentByState', 'unknown'],
    }));
  });

  it.each([
    ['a missing required zone on a medium page', (inputs: any) => {
      inputs.manifest.pageTypes[0].freedom = 'medium';
      inputs.manifest.pageTypes[0].zones[0].freedom = 'medium';
      delete inputs.table.rows.home.unclear.order;
      delete inputs.table.rows.home.unclear.zones.hero;
    }],
    ['one candidate shown in two zones', (inputs: any) => {
      inputs.table.rows.home.unclear.zones.hero.show = 'shared-card';
      inputs.table.rows.home.unclear.zones.support.show = 'shared-card';
    }],
    ['an unmet candidate dependency', (inputs: any) => {
      inputs.table.rows.home.unclear.zones.hero.show = 'hero-alt';
    }],
    ['an excluded candidate pair', (inputs: any) => {
      inputs.table.rows.home.unclear.zones.hero.show = 'hero-alt';
      inputs.table.rows.home.unclear.order = ['hero', 'promo'];
    }],
    ['more shown zones than maxZones', (inputs: any) => {
      inputs.table.rows.home.unclear.order = ['hero', 'support', 'promo'];
    }],
  ])('rejects a synthetic whole page with %s', (_case, invalidate) => {
    const inputs = validSyntheticInputs();
    invalidate(inputs);

    expectRule(inputs, 'whole-page');
  });

  it.each([
    ['a shown copy variant absent from copyVariants', (inputs: any) => { inputs.copyVariants = []; }],
    ['a shown copy variant that is not approved', (inputs: any) => { inputs.copyVariants[0].status = 'draft'; }],
    ['a shown copy variant reviewed before asOf', (inputs: any) => { inputs.copyVariants[0].approval.reviewBy = '2026-09-30'; }],
    ['a shown copy variant with an invalid review-by date', (inputs: any) => { inputs.copyVariants[0].approval.reviewBy = 'not-an-iso-date'; }],
  ])('rejects synthetic copy with %s', (_case, invalidate) => {
    const inputs = validSyntheticInputs();
    invalidate(inputs);

    expectRule(inputs, 'copy');
  });

  it.each([
    ['before', '2026-10-01'],
    ['on', '2026-10-02'],
  ])('accepts approved copy %s its UTC review-by date', (_case, asOf) => {
    const inputs = validSyntheticInputs();
    inputs.asOf = asOf;

    expect(validateDraftTable(inputs)).toEqual({ ok: true, issues: [] });
  });

  it('expires approved copy at the start of the next UTC date', () => {
    const inputs = validSyntheticInputs();
    inputs.asOf = '2026-10-03';

    expectRule(inputs, 'copy');
  });

  it('rejects a synthetic copy slot absent from the manifest zone', () => {
    const inputs: any = validSyntheticInputs();
    inputs.table.rows.home.unclear.zones.hero.copy.unknown = structuredClone(inputs.table.rows.home.unclear.zones.hero.copy.headline);

    expect(expectRule(inputs, 'row-against-manifest').issues).toContainEqual(expect.objectContaining({
      rule: 'row-against-manifest',
      path: ['table', 'rows', 'home', 'unclear', 'zones', 'hero', 'copy', 'unknown'],
    }));
  });

  it.each([
    ['outside its offered variants', (inputs: any) => {
      inputs.copyVariants.push({
        ...structuredClone(inputs.copyVariants[0]),
        id: 'headline-alt',
      });
      inputs.table.rows.home.unclear.zones.hero.copy.headline.show = 'headline-alt';
    }],
    ['instead of the slot default when offered is empty', (inputs: any) => {
      inputs.copyVariants.push({
        ...structuredClone(inputs.copyVariants[0]),
        id: 'headline-alt',
      });
      inputs.table.rows.home.unclear.zones.hero.copy.headline = { offered: [], show: 'headline-alt', reason: 'default: no eligible option' };
    }],
  ])('rejects synthetic copy shown %s', (_case, invalidate) => {
    const inputs = validSyntheticInputs();
    invalidate(inputs);

    expect(expectRule(inputs, 'copy').issues).toContainEqual(expect.objectContaining({
      rule: 'copy',
      path: ['table', 'rows', 'home', 'unclear', 'zones', 'hero', 'copy', 'headline', 'show'],
    }));
  });

  it('rejects a synthetic one-option copy slot without its required pin metadata', () => {
    const inputs: any = validSyntheticInputs();
    inputs.table.rows.home.unclear.zones.hero.copy.headline.pinned = false;
    inputs.table.rows.home.unclear.zones.hero.copy.headline.reason = 'provider choice';

    expect(expectRule(inputs, 'copy').issues).toContainEqual(expect.objectContaining({
      rule: 'copy',
      path: ['table', 'rows', 'home', 'unclear', 'zones', 'hero', 'copy', 'headline'],
    }));
  });

  it.each([
    ['an absent offered variant', (inputs: any) => {
      inputs.table.rows.home.unclear.zones.hero.copy.headline.offered.push('headline-missing');
    }],
    ['an unapproved offered variant', (inputs: any) => {
      inputs.copyVariants.push({
        ...structuredClone(inputs.copyVariants[0]),
        id: 'headline-draft',
        status: 'draft',
        approval: null,
      });
      inputs.table.rows.home.unclear.zones.hero.copy.headline.offered.push('headline-draft');
    }],
    ['a dependency on a policy absent from brand config', (inputs: any) => {
      inputs.copyVariants[0].dependsOn = [{ policy: 'delivery', revision: '1' }];
    }],
    ['a dependency on a changed policy revision', (inputs: any) => {
      inputs.brandConfig.policies = [{ id: 'delivery', revision: '2', effectiveAt: '2026-09-01' }];
      inputs.copyVariants[0].dependsOn = [{ policy: 'delivery', revision: '1' }];
    }],
    ['a variant assigned to a different slot', (inputs: any) => {
      inputs.copyVariants[0].slot.zoneId = 'support';
    }],
  ])('rejects synthetic copy with %s', (_case, invalidate) => {
    const inputs = validSyntheticInputs();
    invalidate(inputs);

    expectRule(inputs, 'copy');
  });

  it('reports one global issue for a bad copy variant referenced by two rows', () => {
    const inputs: any = validSyntheticInputs();
    inputs.brandConfig.intentStates.push({ id: 'deciding', label: 'Deciding', testSentence: 'A synthetic session is deciding when evidence is strong.', unclearRowIsDefault: false });
    inputs.table.rows.home.deciding = structuredClone(inputs.table.rows.home.unclear);
    inputs.copyVariants[0].approval.reviewBy = '2026-09-30';

    const result = expectRule(inputs, 'copy');
    const reviewIssues = result.issues.filter((issue) => (
      issue.rule === 'copy'
      && JSON.stringify(issue.path) === JSON.stringify(['copyVariants', 0, 'approval', 'reviewBy'])
    ));
    expect(reviewIssues).toHaveLength(1);
  });

  it.each([
    ['an expired review-by date', (inputs: any, variant: any) => {
      variant.approval.reviewBy = '2026-09-30';
      return ['copyVariants', 1, 'approval', 'reviewBy'];
    }],
    ['a stale policy revision', (inputs: any, variant: any) => {
      inputs.brandConfig.policies = [{ id: 'delivery', revision: '2', effectiveAt: '2026-09-01' }];
      variant.dependsOn = [{ policy: 'delivery', revision: '1' }];
      return ['copyVariants', 1, 'dependsOn', 0, 'revision'];
    }],
    ['a different slot', (_inputs: any, variant: any) => {
      variant.slot.zoneId = 'support';
      return ['copyVariants', 1, 'slot'];
    }],
  ])('rejects an offered but unshown copy variant with %s', (_case, invalidate) => {
    const inputs: any = validSyntheticInputs();
    const variant = addOfferedUnshownVariant(inputs);
    const expectedPath = invalidate(inputs, variant);

    expect(inputs.table.rows.home.unclear.zones.hero.copy.headline.show).toBe('headline-safe');
    expect(expectRule(inputs, 'copy').issues).toContainEqual(expect.objectContaining({
      rule: 'copy',
      path: expectedPath,
    }));
  });

  it.each([
    ['a page type absent from the manifest', (inputs: any) => {
      inputs.table.zoneTests[0].pageType = 'unknown';
      inputs.table.zoneTests[0].treatmentByState = {};
    }],
    ['a zone absent from its manifest page type', (inputs: any) => {
      inputs.table.zoneTests[0].zoneId = 'unknown';
      inputs.table.zoneTests[0].treatmentByState = {};
    }],
  ])('rejects a synthetic zone test with %s', (_case, invalidate) => {
    const inputs = validSyntheticInputs();
    invalidate(inputs);

    expect(expectRule(inputs, 'row-against-manifest').issues).toContainEqual(expect.objectContaining({
      rule: 'row-against-manifest',
      path: expect.arrayContaining(['table', 'zoneTests', 0]),
    }));
  });

  it('rejects an untreated state row that lacks the tested manifest zone', () => {
    const inputs: any = validSyntheticInputs();
    inputs.brandConfig.intentStates.push({ id: 'deciding', label: 'Deciding', testSentence: 'A synthetic session is deciding when evidence is strong.', unclearRowIsDefault: false });
    inputs.table.rows.home.deciding = structuredClone(inputs.table.rows.home.unclear);
    delete inputs.table.rows.home.deciding.zones.support;
    inputs.table.rows.home.deciding.order = ['hero'];

    expect(expectRule(inputs, 'row-against-manifest').issues).toContainEqual(expect.objectContaining({
      rule: 'row-against-manifest',
      path: ['table', 'rows', 'home', 'deciding', 'zones', 'support'],
    }));
  });

  it('rejects a default zone-test arm that violates a whole-page rule', () => {
    const inputs: any = validSyntheticInputs();
    inputs.manifest.pageTypes[0].zones[0].default = 'hero-alt';
    inputs.table.zoneTests = [{ testId: 'hero-choice', pageType: 'home', zoneId: 'hero', treatmentByState: { unclear: 'hero-default' } }];

    expectArmIssue(inputs, 'whole-page', 'default');
  });

  it('rejects a treatment zone-test arm that violates a whole-page rule', () => {
    const inputs: any = validSyntheticInputs();
    inputs.table.zoneTests = [{ testId: 'hero-choice', pageType: 'home', zoneId: 'hero', treatmentByState: { unclear: 'hero-alt' } }];

    expectArmIssue(inputs, 'whole-page', 'treatment');
  });

  it('rejects a default zone-test arm whose candidate carries a barred tag', () => {
    const inputs: any = validSyntheticInputs();
    inputs.table.rows.home.unclear.zones.support.show = 'support-alt';
    inputs.manifest.candidates['support-default'].tags = ['urgency'];

    expectArmIssue(inputs, 'bars', 'default');
  });

  it('rejects a treatment zone-test arm whose candidate carries a barred tag', () => {
    const inputs: any = validSyntheticInputs();
    inputs.manifest.candidates['support-alt'].tags = ['urgency'];

    expectArmIssue(inputs, 'bars', 'treatment');
  });

  it.each([
    ['a shown candidate carrying a barred tag', (inputs: any) => { inputs.manifest.candidates['hero-default'].tags = ['urgency']; }],
    ['a shown copy variant carrying a barred tag', (inputs: any) => { inputs.copyVariants[0].tags = ['reassurance']; }],
  ])('rejects synthetic content with %s', (_case, invalidate) => {
    const inputs = validSyntheticInputs();
    invalidate(inputs);

    expectRule(inputs, 'bars');
  });
});
