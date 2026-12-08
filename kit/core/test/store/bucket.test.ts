import { describe, expect, it } from 'vitest';

import { createMemoryBucket } from '../../src/store/bucket.js';

describe('memory R2 bucket', () => {
  it('keeps the first object when a create-only put repeats its key', async () => {
    const bucket = createMemoryBucket();
    const onlyIfAbsent = new Headers({ 'If-None-Match': '*' });

    expect(await bucket.put('synthetic-key', 'first', { onlyIf: onlyIfAbsent })).not.toBeNull();
    expect(await bucket.put('synthetic-key', 'second', { onlyIf: onlyIfAbsent })).toBeNull();

    const stored = await bucket.get('synthetic-key');
    expect(stored).not.toBeNull();
    expect(await stored!.text()).toBe('first');
  });
});
