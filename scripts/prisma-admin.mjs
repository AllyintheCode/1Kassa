// Runs Prisma CLI as the DB owner (migrations need DDL rights the API role lacks).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { loadEnv, ROOT } from './lib-env.mjs';

const env = loadEnv();
const args = process.argv.slice(2);
const res = spawnSync('npx', ['prisma', ...args, '--schema', path.join(ROOT, 'apps/api/prisma/schema.prisma')], {
  stdio: 'inherit',
  shell: true,
  cwd: path.join(ROOT, 'apps/api'),
  env: { ...env, DATABASE_URL: env.MIGRATION_DATABASE_URL },
});
process.exit(res.status ?? 1);
