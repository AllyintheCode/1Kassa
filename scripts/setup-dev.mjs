// `npm run setup` — first-time local setup: .env with random secrets, DB, migrations, dev seed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { ROOT, loadEnv } from './lib-env.mjs';
import { startDb } from './lib-db.mjs';

const envFile = path.join(ROOT, '.env');
if (!fs.existsSync(envFile)) {
  const tpl = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  const out = tpl.replace(/__generate__/g, () => crypto.randomBytes(24).toString('base64url'));
  fs.writeFileSync(envFile, out);
  console.log('[setup] created .env with random secrets');
}
const env = loadEnv();
if (env.NODE_ENV === 'production') {
  console.error('[setup] refusing to run in production');
  process.exit(1);
}
const pg = await startDb(env);
const run = (cmd, args, extra = {}) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: true, cwd: ROOT, env: { ...process.env, ...extra } });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed`);
};
try {
  run('node', ['scripts/prisma-admin.mjs', 'migrate', 'deploy']);
  run('npm', ['run', 'seed', '-w', '@birkassa/api']);
} finally {
  await pg.stop();
}
console.log('\n[setup] done. Start everything with:  npm run dev');
console.log(`[setup] dev login: ${env.SEED_OWNER_EMAIL} / (SEED_OWNER_PASSWORD in .env)`);
