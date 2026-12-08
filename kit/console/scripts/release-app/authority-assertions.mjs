import assert from 'node:assert/strict';
export function assertDenied(status, body, protectedText) {
  assert.ok([401, 403].includes(status), `protected request returned ${status}, expected denied`);
  assert.equal(body.includes(protectedText), false, 'denied response leaked protected store details');
}
