// Loads root .env with ${VAR} expansion (no external dependency needed).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function loadEnv() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) throw new Error('.env not found — run `npm run setup` first');
  const raw = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) raw[m[1]] = m[2];
  }
  const expand = (v) => v.replace(/\$\{([A-Z0-9_]+)\}/g, (_, k) => raw[k] ?? process.env[k] ?? '');
  for (const [k, v] of Object.entries(raw)) if (process.env[k] === undefined) process.env[k] = expand(v);
  return process.env;
}
