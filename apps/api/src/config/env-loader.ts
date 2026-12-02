import fs from 'node:fs';
import path from 'node:path';

/** Finds the monorepo root (folder whose package.json declares workspaces). */
export function findRoot(start: string = __dirname): string {
  let dir = start;
  for (let i = 0; i < 8; i++) {
    const pkg = path.join(dir, 'package.json');
    if (fs.existsSync(pkg) && (JSON.parse(fs.readFileSync(pkg, 'utf8')) as { workspaces?: unknown }).workspaces) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

/** Loads the root .env (or ENV_FILE) with ${VAR} expansion. Values already in process.env win. */
export function loadRootEnv(): void {
  const file = path.resolve(findRoot(), process.env.ENV_FILE ?? '.env');
  if (!fs.existsSync(file)) return;
  const raw: Record<string, string> = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m?.[1] !== undefined) raw[m[1]] = m[2] ?? '';
  }
  const expand = (v: string) => v.replace(/\$\{([A-Z0-9_]+)\}/g, (_, k: string) => raw[k] ?? process.env[k] ?? '');
  for (const [k, v] of Object.entries(raw)) if (process.env[k] === undefined) process.env[k] = expand(v);
}
