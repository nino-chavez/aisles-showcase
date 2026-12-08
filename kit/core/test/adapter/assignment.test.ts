import { describe, expect, it } from 'vitest';

import {
  assignVisitor,
  armFor,
  createAssignment,
  decodeAssignmentSalt,
  hashCartKey,
  hmacSha256Bytes,
  zoneTestSalt,
} from '../../src/adapter/assignment.js';

const encoder = new TextEncoder();

function hex(bytes: Uint8Array): string {
  return [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('');
}

describe('visitor assignment', () => {
  it('accepts only a 32-byte unpadded base64url assignment salt', () => {
    expect(decodeAssignmentSalt('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')).toHaveLength(32);
    expect(() => decodeAssignmentSalt('not base64')).toThrow('assignment salt must be unpadded base64url');
    expect(() => decodeAssignmentSalt('AAAA')).toThrow('assignment salt must decode to 32 bytes');
  });

  it('calculates the RFC 4231 test case 1 HMAC-SHA-256 digest', async () => {
    const digest = await hmacSha256Bytes(new Uint8Array(20).fill(0x0b), 'Hi There');

    expect(hex(digest)).toBe('b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7');
  });

  it('keeps one visitor in the same group', async () => {
    const assignment = await createAssignment(encoder.encode('synthetic-client-assignment-salt'));

    const first = await assignment.assign('AAECAwQFBgcICQoLDA0ODw', 0.27);
    expect(first).toEqual({ group: 'control', u: 0.019911580345347346 });
    expect(await assignment.assign('AAECAwQFBgcICQoLDA0ODw', 0.27)).toEqual(first);
  });

  it('keeps the observed control share within one percentage point over 100,000 synthetic visitors', async () => {
    const assignment = await createAssignment(encoder.encode('synthetic-client-assignment-salt'));
    const holdoutShare = 0.17;
    let controls = 0;

    for (let index = 0; index < 100_000; index += 1) {
      if ((await assignment.assign(`visitor-${index}`, holdoutShare)).group === 'control') controls += 1;
    }

    expect(Math.abs(controls / 100_000 - holdoutShare)).toBeLessThanOrEqual(0.01);
  }, 30_000);

  it('derives zone-test salts that differ from the client assignment salt', async () => {
    const salt = encoder.encode('synthetic-client-assignment-salt');
    const derived = await zoneTestSalt(salt, 'run-42');

    expect(hex(derived)).not.toBe(hex(salt));
    expect(hex(derived)).toBe('26d6d91bf81216a0e3be0f5e3642a8a902caa3f2960b13508059909d42827fc1');
    expect(hex(derived)).toBe(hex(await zoneTestSalt(salt, 'run-42')));
  });

  it('hashes a bare cart token stably and separates client salts', async () => {
    const firstSalt = encoder.encode('synthetic-client-assignment-salt');
    const secondSalt = encoder.encode('other-synthetic-assignment-salt');

    const first = await hashCartKey(firstSalt, 'bare-cart-token');
    expect(await hashCartKey(firstSalt, 'bare-cart-token')).toBe(first);
    expect(await hashCartKey(secondSalt, 'bare-cart-token')).not.toBe(first);
  });

  it('refuses a cart ID containing its access secret before hashing', async () => {
    await expect(hashCartKey(null as unknown as Uint8Array, 'bare-cart-token?key=secret')).rejects.toThrow(
      'cart token must not contain an access secret',
    );
  });

  it('assigns control below the configured holdout share', async () => {
    const salt = encoder.encode('synthetic-client-assignment-salt');
    const result = await assignVisitor(salt, 'AAECAwQFBgcICQoLDA0ODw', 0.02);

    expect(result).toEqual({ group: 'control', u: expect.any(Number) });
  });

  it('keeps an arm stable, separates runs, and balances candidates', async () => {
    const salt = encoder.encode('synthetic-client-assignment-salt');
    const first = await armFor(salt, 'visitor-1', 'run-1');
    expect(await armFor(salt, 'visitor-1', 'run-1')).toBe(first);
    expect(await armFor(salt, 'visitor-1', 'run-2')).not.toBe(first);
    let candidates = 0;
    for (let index = 0; index < 100_000; index += 1) if (await armFor(salt, `zone-visitor-${index}`, 'run-1') === 'candidate') candidates += 1;
    expect(Math.abs(candidates / 100_000 - 0.5)).toBeLessThanOrEqual(0.01);
  }, 30_000);
});
