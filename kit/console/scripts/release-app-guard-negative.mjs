import assert from 'node:assert/strict';
import { assertDenied } from './release-app/authority-assertions.mjs';
assertDenied(403, 'Store access could not be verified.', 'Private store');
assert.throws(() => assertDenied(200, 'Private store', 'Private store'), /expected denied/);
assert.throws(() => assertDenied(403, 'Private store', 'Private store'), /leaked/);
console.log('Authority assertion rejects a successful response and leaked denied response. Actual guard is exercised by release-app-run.');
