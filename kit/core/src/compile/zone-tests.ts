import { ZoneTestDefSchema, type ZoneTestDef } from '../contracts/layout-table-and-pointer.js';
import type { BrandConfig } from '../contracts/brand-config.js';
import type { PageManifest } from '../contracts/page-manifest.js';
import type { EffectiveZonePolicy, PolicyIssue } from './policy.js';

/** Transport bounds for saved definitions; these do not authorize starting a test. */
export const CompileZoneTestsSchema = ZoneTestDefSchema.extend({
  testId: ZoneTestDefSchema.shape.testId.min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/),
  pageType: ZoneTestDefSchema.shape.pageType.min(1).max(128),
}).strict().refine(value => Object.keys(value.treatmentByState).length > 0 && Object.keys(value.treatmentByState).length <= 128,
  'a saved test requires one or more bounded treatment states').array().max(128)
  .refine(value => new Set(value.map(test => test.testId)).size === value.length, 'test IDs must be unique');

export function validateCompileZoneTests(input: {
  manifest: PageManifest; brandConfig: BrandConfig; zoneTests?: ZoneTestDef[];
}, policies: EffectiveZonePolicy[]): PolicyIssue[] {
  const parsed = CompileZoneTestsSchema.safeParse(input.zoneTests ?? []);
  if (!parsed.success) return [{ rule: 'schema', path: 'zoneTests', message: parsed.error.message }];
  const issues: PolicyIssue[] = [];
  const states = new Set(input.brandConfig.intentStates.map(state => state.id));
  for (const test of parsed.data) {
    const base = policies.find(policy => policy.pageTypeId === test.pageType && policy.zoneId === test.zoneId && policy.stateId === undefined);
    for (const [state, candidate] of Object.entries(test.treatmentByState)) {
      const policy = policies.find(policy => policy.pageTypeId === test.pageType && policy.zoneId === test.zoneId && policy.stateId === state) ?? base;
      const tags = input.manifest.candidates[candidate]?.tags ?? [];
      const barred = input.brandConfig.barredTags[state] ?? [];
      if (!states.has(state) || !policy || !policy.allowedCandidates.includes(candidate) || tags.some(tag => barred.includes(tag))) {
        issues.push({ rule: 'unknown_id', path: `zoneTests.${test.testId}.treatmentByState.${state}`, message: 'test treatment must name a permitted candidate in a current page, zone and state' });
      }
    }
  }
  return issues;
}
