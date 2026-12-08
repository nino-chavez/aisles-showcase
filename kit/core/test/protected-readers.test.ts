import { describe, expect, it } from 'vitest';
import { PublicationHistoryRequestSchema } from '../src/contracts/protected-readers.js';

describe('protected reader contracts', () => {
  it('bounds the immutable journal page and rejects a malformed cursor', () => {
    expect(PublicationHistoryRequestSchema.safeParse({ limit: 32 }).success).toBe(true);
    expect(PublicationHistoryRequestSchema.safeParse({ limit: 33 }).success).toBe(false);
    expect(PublicationHistoryRequestSchema.safeParse({ limit: 1, cursor: 0 }).success).toBe(false);
  });
});
