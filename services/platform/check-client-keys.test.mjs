import assert from 'node:assert/strict';
import test from 'node:test';
import { hasPrivilegedKey } from './check-client-keys.mjs';

const jwt = (role) => [
  Buffer.from('{"alg":"HS256"}').toString('base64url'),
  Buffer.from(JSON.stringify({ role })).toString('base64url'),
  'fake-signature',
].join('.');

test('rejects new secret keys and legacy service-role JWTs', () => {
  assert.equal(hasPrivilegedKey('sb_secret_' + 'x'.repeat(24)), true);
  assert.equal(hasPrivilegedKey(jwt('service_role')), true);
});

test('accepts public keys and runtime environment variable names', () => {
  assert.equal(hasPrivilegedKey('sb_publishable_' + 'x'.repeat(24)), false);
  assert.equal(hasPrivilegedKey(jwt('anon')), false);
  assert.equal(hasPrivilegedKey(jwt('authenticated')), false);
  assert.equal(hasPrivilegedKey('SUPABASE_SERVICE_ROLE_KEY'), false);
});
