import type { IntentStateDef } from '../contracts/brand-config.js';

// 02-functional-architecture.md:210-218: the shipped states and their test sentences are decided.
export const DEFAULT_INTENT_STATES = [
  {
    id: 'deciding',
    label: 'Deciding',
    testSentence: 'the shopper arrives knowing what they want and heads for a specific product',
  },
  {
    id: 'comparing',
    label: 'Comparing',
    testSentence: 'the shopper is weighing a few options side by side',
  },
  {
    id: 'hesitating',
    label: 'Hesitating',
    testSentence: 'the shopper is close to buying but holding back over price, returns or delivery',
  },
  {
    id: 'exploring',
    label: 'Exploring',
    testSentence: 'the shopper is browsing for range and ideas, with nothing specific in mind',
  },
  {
    id: 'unclear',
    label: 'Unclear',
    testSentence: "no other state is read with enough certainty; the page stays today's page",
    unclearRowIsDefault: true,
  },
] as const satisfies readonly IntentStateDef[];
