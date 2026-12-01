import assert from 'node:assert/strict';
import test from 'node:test';
import { hasPrivilegedKey, hasPrivilegedKeyInFile } from './check-client-keys.mjs';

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

test('scans little- and big-endian UTF-16 files with and without a BOM', () => {
  const secret = 'sb_secret_' + 'x'.repeat(24);
  const publishable = 'sb_publishable_' + 'x'.repeat(24);
  for (const [key, expected] of [[secret, true], [jwt('service_role'), true], [publishable, false]]) {
    const line = `const 密钥 = "${key}";\r\n`;
    const le = Buffer.from(line, 'utf16le');
    const be = Buffer.from(le).swap16();
    assert.equal(hasPrivilegedKeyInFile(le), expected);
    assert.equal(hasPrivilegedKeyInFile(be), expected);
    assert.equal(hasPrivilegedKeyInFile(Buffer.concat([Buffer.from([0xff, 0xfe]), le])), expected);
    assert.equal(hasPrivilegedKeyInFile(Buffer.concat([Buffer.from([0xfe, 0xff]), be])), expected);
  }
});

test('scans UTF-8 text containing NUL bytes and accepts unrelated binary data', () => {
  const secret = 'sb_secret_' + 'x'.repeat(24);
  assert.equal(hasPrivilegedKeyInFile(Buffer.from(secret)), true);
  assert.equal(hasPrivilegedKeyInFile(Buffer.from(`\0"${secret}"\0`)), true);
  assert.equal(hasPrivilegedKeyInFile(Buffer.from(`\0"${jwt('service_role')}"\0`)), true);
  assert.equal(hasPrivilegedKeyInFile(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff])), false);
});
