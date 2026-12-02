// `npm run neon:setup` — prepares the Neon database for the API.
// Reads Neon variables from .env.neon.local (written by `neon env pull --file .env.neon.local`),
// creates the restricted role erp_app, applies migrations, seeds, and writes .env.cloud.local.
// Both files are git-ignored. No secret is printed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import pg from 'pg';
import { ROOT } from './lib-env.mjs';

const parse = (file) =>
  fs.existsSync(file)
    ? Object.fromEntries(
        fs
          .readFileSync(file, 'utf8')
          .split(/\r?\n/)
          .map((l) => l.match(/^([A-Z0-9_]+)=(.*)$/))
          .filter(Boolean)
          .map((m) => [m[1], m[2].replace(/^["']|["']$/g, '')]),
      )
    : {};

const neon = parse(path.join(ROOT, '.env.neon.local'));
if (!neon.DATABASE_URL || !neon.DATABASE_URL_UNPOOLED) {
  throw new Error('Run `neon env pull --file .env.neon.local` first');
}

const outFile = path.join(ROOT, '.env.cloud.local');
const prev = parse(outFile);
const secret = () => crypto.randomBytes(32).toString('base64url');
const appPassword = prev.DATABASE_URL ? decodeURIComponent(new URL(prev.DATABASE_URL).password) : `Bk1!${secret()}`;

/** Owner URL: direct connection (migrations and seed only). */
const ownerUrl = new URL(neon.DATABASE_URL_UNPOOLED);
ownerUrl.searchParams.set('sslmode', 'require');
ownerUrl.searchParams.delete('channel_binding');
ownerUrl.searchParams.set('connect_timeout', '15');

/** API URL: pooled connection as the restricted role, so row-level security applies. */
const appUrl = new URL(neon.DATABASE_URL);
appUrl.username = 'erp_app';
appUrl.password = appPassword;
appUrl.searchParams.set('sslmode', 'require');
appUrl.searchParams.delete('channel_binding');
appUrl.searchParams.set('pgbouncer', 'true');
appUrl.searchParams.set('connect_timeout', '15');

const admin = new URL(ownerUrl);
admin.searchParams.set('sslmode', 'verify-full');
const client = new pg.Client({ connectionString: admin.toString() });
await client.connect();
const db = ownerUrl.pathname.slice(1);
const literal = client.escapeLiteral(appPassword);
const exists = (await client.query("select 1 from pg_roles where rolname = 'erp_app'")).rowCount > 0;
await client.query(
  exists ? `alter role erp_app login password ${literal}` : `create role erp_app login nobypassrls nocreatedb nocreaterole password ${literal}`,
);
await client.query(`grant connect on database ${client.escapeIdentifier(db)} to erp_app`);
await client.query('grant usage on schema public to erp_app');
await client.query('alter default privileges in schema public grant select, insert, update, delete on tables to erp_app');
await client.query('alter default privileges in schema public grant usage, select on sequences to erp_app');
await client.end();
console.log(`[neon] role erp_app ${exists ? 'updated' : 'created'}`);

const values = {
  NODE_ENV: 'development',
  DATABASE_URL: appUrl.toString(),
  MIGRATION_DATABASE_URL: ownerUrl.toString(),
  API_PORT: prev.API_PORT ?? '4000',
  WEB_ORIGIN: prev.WEB_ORIGIN ?? 'http://localhost:3000',
  API_INTERNAL_URL: prev.API_INTERNAL_URL ?? 'http://127.0.0.1:4000',
  JWT_ACCESS_SECRET: prev.JWT_ACCESS_SECRET ?? secret(),
  PASSWORD_PEPPER: prev.PASSWORD_PEPPER ?? secret(),
  ACCESS_TOKEN_TTL_SECONDS: '600',
  REFRESH_TOKEN_TTL_DAYS: '30',
  SEED_OWNER_EMAIL: prev.SEED_OWNER_EMAIL ?? 'owner@demo.az',
  SEED_OWNER_PASSWORD: prev.SEED_OWNER_PASSWORD ?? secret().slice(0, 20),
};
fs.writeFileSync(outFile, Object.entries(values).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
console.log('[neon] wrote .env.cloud.local');

const run = (args, env) => {
  const r = spawnSync(`npm ${args}`, { cwd: ROOT, shell: true, stdio: 'inherit', env: { ...process.env, ...values, ...env } });
  if (r.status !== 0) throw new Error(`npm ${args} failed`);
};
const asOwner = { DATABASE_URL: values.MIGRATION_DATABASE_URL };
run('exec -- prisma migrate deploy --schema apps/api/prisma/schema.prisma', asOwner);
// Demo data is optional: pass --no-demo for a real production database.
if (!process.argv.includes('--no-demo')) run('run seed -w @birkassa/api', asOwner);
console.log('[neon] done. Login: SEED_OWNER_EMAIL / SEED_OWNER_PASSWORD in .env.cloud.local');
