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

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const files = execFileSync('git', [
    'ls-files', '--cached', '--others', '--exclude-standard', '-z', '--',
    'desktop', 'extension', 'apps/admin', 'services/platform/admin',
  ], { cwd: root, encoding: 'utf8' });

  let failed = false;
  for (const file of new Set(files.split('\0').filter(Boolean))) {
    const path = resolve(root, file);
    let bytes;
    try {
      bytes = readFileSync(path);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    if (!bytes.includes(0) && hasPrivilegedKey(bytes.toString('utf8'))) {
      console.error(`Privileged Supabase key in client file: ${file}`);
      failed = true;
    }
  }
  if (failed) process.exitCode = 1;
}
