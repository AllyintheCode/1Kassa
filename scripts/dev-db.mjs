// `npm run db:start` — runs the embedded dev database until Ctrl+C.
import { loadEnv } from './lib-env.mjs';
import { startDb } from './lib-db.mjs';

const env = loadEnv();
const pg = await startDb(env);
console.log(`[db] PostgreSQL ready on 127.0.0.1:${env.DEV_PG_PORT} (Ctrl+C to stop)`);
let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  console.log('[db] stopping…');
  await pg.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
