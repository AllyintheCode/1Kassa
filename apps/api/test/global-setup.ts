import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { loadRootEnv } from '../src/config/env-loader';

const TEST_DB = 'birkassa_test';

function withDb(url: string, db: string): string {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
}

/**
 * Recreates `birkassa_test` and applies all migrations (incl. RLS, triggers, grants).
 * Never touches the development database. Requires PostgreSQL to be running
 * (`npm run db:start` locally; a service container in CI).
 */
export default async function globalSetup(): Promise<void> {
  loadRootEnv();
  const adminUrl = process.env.MIGRATION_DATABASE_URL;
  const appUrl = process.env.DATABASE_URL;
  if (!adminUrl || !appUrl) throw new Error('MIGRATION_DATABASE_URL and DATABASE_URL are required for e2e tests');

  const admin = new PrismaClient({ datasources: { db: { url: withDb(adminUrl, 'postgres') } } });
  try {
    await admin.$connect();
  } catch (e) {
    throw new Error(`PostgreSQL is not reachable — start it with \`npm run db:start\`. (${(e as Error).message})`);
  }
  try {
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.$executeRawUnsafe(`CREATE DATABASE ${TEST_DB} ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0`);
  } finally {
    await admin.$disconnect();
  }

  const migrate = spawnSync('npx', ['prisma', 'migrate', 'deploy', '--schema', path.join(__dirname, '..', 'prisma', 'schema.prisma')], {
    shell: true,
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: withDb(adminUrl, TEST_DB) },
  });
  if (migrate.status !== 0) throw new Error('prisma migrate deploy failed for the test database');

  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = withDb(appUrl, TEST_DB);
  process.env.TEST_ADMIN_DATABASE_URL = withDb(adminUrl, TEST_DB);
  process.env.LOGIN_RATE_LIMIT_PER_MIN = '1000';
}
