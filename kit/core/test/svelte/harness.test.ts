import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';

import Today from './fixtures/Today.svelte';
import Wrapped from './fixtures/Wrapped.svelte';
import { withoutComments } from './equivalence.js';

describe('Svelte server rendering harness', () => {
  it('shows why equivalence ignores comments: a wrapper adds a hydration comment and nothing else', () => {
    const today = render(Today).body;
    const wrapped = render(Wrapped).body;
    expect(wrapped).not.toBe(today);
    expect(withoutComments(wrapped)).toBe(withoutComments(today));
    expect(withoutComments(today)).toBe('<section class="hero"><h1>Today</h1></section>');
  });
});
