import { describe, expect, it } from 'vitest';

import { IntentStateDefSchema } from '../../src/contracts/brand-config.js';
import { DEFAULT_INTENT_STATES } from '../../src/signals/default-states.js';

describe('DEFAULT_INTENT_STATES', () => {
  it('ships the five schema-valid states with the accepted test sentences', () => {
    expect(DEFAULT_INTENT_STATES.every((state) => IntentStateDefSchema.safeParse(state).success)).toBe(true);
    expect(DEFAULT_INTENT_STATES.map(({ id, testSentence }) => ({ id, testSentence }))).toEqual([
      { id: 'deciding', testSentence: 'the shopper arrives knowing what they want and heads for a specific product' },
      { id: 'comparing', testSentence: 'the shopper is weighing a few options side by side' },
      { id: 'hesitating', testSentence: 'the shopper is close to buying but holding back over price, returns or delivery' },
      { id: 'exploring', testSentence: 'the shopper is browsing for range and ideas, with nothing specific in mind' },
      { id: 'unclear', testSentence: "no other state is read with enough certainty; the page stays today's page" },
    ]);
    expect(DEFAULT_INTENT_STATES.at(-1)).toMatchObject({ id: 'unclear', unclearRowIsDefault: true });
  });
});
