import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function hasPrivilegedKey(source) {
  if (/\bsb_secret_[A-Za-z0-9_-]{16,}\b/.test(source)) return true;
  for (const [, payload] of source.matchAll(/\beyJ[A-Za-z0-9_-]+\.([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+/g)) {
    try {
      if (JSON.parse(Buffer.from(payload, 'base64url')).role === 'service_role') return true;
    } catch {
      // This token is not a JSON JWT.
    }
  }
  return false;
}

const utf16Encodings = [
  { encoding: 'utf-16le', bom: Buffer.from([0xff, 0xfe]), littleEndian: true },
  { encoding: 'utf-16be', bom: Buffer.from([0xfe, 0xff]), littleEndian: false },
].map(({ encoding, bom, littleEndian }) => ({
  decoder: new TextDecoder(encoding),
  bom,
  // Both supported key formats start with ASCII, even in UTF-16 files without a BOM.
  prefixes: ['sb_secret_', 'eyJ'].map((prefix) => {
    const bytes = Buffer.from(prefix, 'utf16le');
    return littleEndian ? bytes : bytes.swap16();
  }),
}));

export function hasPrivilegedKeyInFile(bytes) {
  for (const { decoder, bom, prefixes } of utf16Encodings) {
    if (bytes.subarray(0, bom.length).equals(bom) || prefixes.some(prefix => bytes.includes(prefix))) {
      if (hasPrivilegedKey(decoder.decode(bytes))) return true;
    }
  }
  return hasPrivilegedKey(bytes.toString('utf8'));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  // 带文件参数时只查这些文件（发布流程用它查打好的可执行文件，不管它在不在 git 里）。
  const explicit = process.argv.slice(2);
  const files = explicit.length ? explicit.join('\0') : execFileSync('git', [
    'ls-files', '--cached', '--others', '--exclude-standard', '-z', '--',
    'desktop', 'extension', 'apps/admin', 'services/platform/admin',
  ], { cwd: root, encoding: 'utf8' });

  let failed = false;
  for (const file of new Set(files.split('\0').filter(Boolean))) {
    const path = explicit.length ? resolve(file) : resolve(root, file);
    let bytes;
    try {
      bytes = readFileSync(path);
    } catch (error) {
      if (error.code === 'ENOENT') {
        if (explicit.length) {
          console.error(`File to scan does not exist: ${file}`);
          failed = true;
        }
        continue;
      }
      throw error;
    }
    if (hasPrivilegedKeyInFile(bytes)) {
      console.error(`Privileged Supabase key in client file: ${file}`);
      failed = true;
    }
  }
  if (failed) process.exitCode = 1;
}
