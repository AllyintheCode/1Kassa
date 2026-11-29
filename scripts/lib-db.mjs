// Embedded PostgreSQL for local development (no Docker required).
import fs from 'node:fs';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { ROOT } from './lib-env.mjs';

export const DATA_DIR = path.join(ROOT, '.data', 'pg');

export async function startDb(env) {
  const pg = new EmbeddedPostgres({
    databaseDir: DATA_DIR,
    user: 'postgres',
    password: env.DEV_PG_SUPERUSER_PASSWORD,
    port: Number(env.DEV_PG_PORT),
    persistent: true,
    // Windows defaults to WIN1252, which cannot store Azerbaijani letters (ə, ş, ğ…). Force UTF-8.
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    onLog: () => {},
  });
  if (!fs.existsSync(path.join(DATA_DIR, 'PG_VERSION'))) {
    console.log('[db] initialising cluster in', DATA_DIR);
    await pg.initialise();
  }
  await pg.start();
  await ensureDatabase(pg, env);
  return pg;
}

async function ensureDatabase(pg, env) {
  const admin = pg.getPgClient('postgres', '127.0.0.1');
  await admin.connect();
  try {
    const db = await admin.query("select 1 from pg_database where datname = 'birkassa'");
    if (db.rowCount === 0) {
      await admin.query("create database birkassa encoding 'UTF8' lc_collate 'C' lc_ctype 'C' template template0");
      console.log('[db] created database birkassa');
    }
    const role = await admin.query("select 1 from pg_roles where rolname = 'erp_app'");
    const pw = env.ERP_APP_DB_PASSWORD.replace(/'/g, "''");
    if (role.rowCount === 0) {
      // NOSUPERUSER + NOBYPASSRLS: row-level security applies to the API.
      await admin.query(`create role erp_app login nosuperuser nobypassrls nocreatedb nocreaterole password '${pw}'`);
      console.log('[db] created role erp_app');
    } else {
      await admin.query(`alter role erp_app login password '${pw}'`);
    }
  } finally {
    await admin.end();
  }
  const app = pg.getPgClient('birkassa', '127.0.0.1');
  await app.connect();
  try {
    await app.query('grant connect on database birkassa to erp_app');
    await app.query('grant usage on schema public to erp_app');
    await app.query('alter default privileges for role postgres in schema public grant select, insert, update, delete on tables to erp_app');
    await app.query('alter default privileges for role postgres in schema public grant usage, select on sequences to erp_app');
  } finally {
    await app.end();
  }
}
