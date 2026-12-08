import { describe, expect, it } from 'vitest';
import { PROTECTED_READER_LIMITS } from '../src/edge/protected-reader-bounds.js';

describe('protected reader limits', () => {
  it('uses a fixed deadline and bounded recent-reader capacity', () => {
    expect(PROTECTED_READER_LIMITS).toMatchObject({ timeoutMs: 5_000, concurrent: 8, objectBytes: 64_000, chunks: 256 });
  });
});
