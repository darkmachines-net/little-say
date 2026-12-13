/** @file Exercises schema compatibility, maintenance indexes, atomic transactions and per-worker health in isolated PostgreSQL. */
import pg from 'pg';
import { PG_MIGRATE_LOCK_ID } from 'node-pg-migrate';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { checkDatabase, migrateDatabase, SCHEMA_VERSIONS, transaction } from '../src/database';
import { testDatabase } from './postgres-fixture';

let database: Awaited<ReturnType<typeof testDatabase>>;
beforeEach(async () => { database = await testDatabase(); });
afterEach(async () => { await database?.close(); });

it('reports a stale polling container as unhealthy even while a sibling is active, then recovers on its own heartbeat', async () => {
  const { config, pool } = database;
  const exitCode = process.exitCode;
  const probe = async () => {
    vi.resetModules();
    process.exitCode = 0;
    await import('../src/worker-health');
    return process.exitCode;
  };
  try {
    for (const [key, value] of Object.entries({
      PGHOST: config.host, PGPORT: String(config.port), PGDATABASE: config.database, PGUSER: config.user,
      PGPASSWORD: String(config.password), PGOPTIONS: config.options, PGSSLMODE: config.ssl ? 'verify-full' : 'disable',
      HOSTNAME: 'worker-a',
    })) vi.stubEnv(key, value);
    await pool.query("INSERT INTO worker_heartbeats(id,seen_at) VALUES ('worker-a',now()-interval '45 seconds'),('worker-b',now())");
    expect(await probe()).toBe(1);
    await pool.query("UPDATE worker_heartbeats SET seen_at=now() WHERE id='worker-a'");
    expect(await probe()).toBe(0);
    await pool.query('DROP TABLE worker_heartbeats');
    expect(await probe()).toBe(1);
  } finally {
    process.exitCode = exitCode;
    vi.unstubAllEnvs();
  }
});

it('initializes account tables and repeats migrations without duplicate versions', async () => {
  await checkDatabase(database.pool);
  await migrateDatabase({ ...database.config, options: undefined }, database.schema);
  await checkDatabase(database.pool);
  const versions = await database.pool.query('SELECT name FROM pgmigrations ORDER BY id');
  expect(versions.rows.map(row => row.name)).toEqual(SCHEMA_VERSIONS);
  const tables = await database.pool.query('SELECT tablename FROM pg_tables WHERE schemaname = $1 ORDER BY tablename', [database.schema]);
  expect(tables.rows.map(row => row.tablename)).toEqual(['account_assets', 'account_deletions', 'account_snapshots', 'accounts', 'ai_cancellations', 'ai_image_work', 'ai_jobs', 'browser_sessions', 'media_grants', 'media_objects', 'pgmigrations', 'revoked_browser_sessions', 'service_records', 'web_sessions', 'worker_heartbeats']);
});

it('keeps all maintenance indexes valid across repeated migrations', async () => {
  await migrateDatabase(database.config, database.schema);
  const names = ['account_deletions_due', 'media_grants_owner', 'media_objects_private'];
  const { rows } = await database.pool.query(`SELECT relname FROM pg_class c JOIN pg_index i ON i.indexrelid=c.oid
    WHERE c.relnamespace=$1::regnamespace AND c.relname=ANY($2::text[]) AND i.indisvalid ORDER BY relname`, [database.schema, names]);
  expect(rows.map(row => row.relname)).toEqual(names);
});

it('appends accounts to an existing foundation database without changing its prior ledger', async () => {
  await database.pool.query('DROP TABLE ai_cancellations, ai_image_work, ai_jobs, media_grants, media_objects, service_records, web_sessions, worker_heartbeats, account_assets, account_deletions, account_snapshots, browser_sessions, revoked_browser_sessions, accounts');
  await database.pool.query('DELETE FROM pgmigrations WHERE name>=$1', [SCHEMA_VERSIONS[1]]);
  const before = (await database.pool.query('SELECT id,name,run_on FROM pgmigrations ORDER BY id')).rows;
  await migrateDatabase(database.config, database.schema);
  expect((await database.pool.query('SELECT id,name,run_on FROM pgmigrations ORDER BY id')).rows.slice(0, 1)).toEqual(before);
  await expect(checkDatabase(database.pool)).resolves.toBeUndefined();
});

it('rejects an unmigrated schema and becomes ready after explicit migration', async () => {
  await database.pool.query('DROP TABLE ai_cancellations, ai_image_work, ai_jobs, media_grants, media_objects, service_records, web_sessions, worker_heartbeats, account_assets, account_deletions, account_snapshots, browser_sessions, revoked_browser_sessions, accounts, pgmigrations');
  await expect(checkDatabase(database.pool)).rejects.toThrow();
  await migrateDatabase(database.config, database.schema);
  await expect(checkDatabase(database.pool)).resolves.toBeUndefined();
});

it('refuses migration while another session owns the migration lock and recovers after release', async () => {
  const owner = await database.pool.connect();
  try {
    await owner.query('SELECT pg_advisory_lock($1)', [PG_MIGRATE_LOCK_ID]);
    await expect(migrateDatabase(database.config, database.schema)).rejects.toThrow('Another migration is already running');
  } finally {
    await owner.query('SELECT pg_advisory_unlock($1)', [PG_MIGRATE_LOCK_ID]);
    owner.release();
  }
  await migrateDatabase(database.config, database.schema);
  await expect(checkDatabase(database.pool)).resolves.toBeUndefined();
});

it.each(['missing', 'future', 'legacy'])('rejects %s migration history', async variant => {
  if (variant === 'missing') await database.pool.query('DELETE FROM pgmigrations');
  else if (variant === 'future') await database.pool.query("INSERT INTO pgmigrations (name, run_on) VALUES ('1760000000001_unknown', now())");
  else await database.pool.query("UPDATE pgmigrations SET name = '1760000000000_initial'");
  await expect(checkDatabase(database.pool)).rejects.toThrow('Postgres schema is incompatible');
});

it('refuses to report migration success for an unknown newer history and preserves that history', async () => {
  await database.pool.query("INSERT INTO pgmigrations (name, run_on) VALUES ('1760000000001_unknown', now())");
  await expect(migrateDatabase(database.config, database.schema)).rejects.toThrow('Postgres schema is incompatible');
  expect((await database.pool.query('SELECT name FROM pgmigrations ORDER BY id')).rows.map(row => row.name)).toEqual([...SCHEMA_VERSIONS, '1760000000001_unknown']);
});

it('commits successful work, rolls back failed work, and releases the only connection for recovery', async () => {
  const pool = new pg.Pool({ ...database.config, max: 1, connectionTimeoutMillis: 1000 });
  try {
    await pool.query('CREATE TABLE atomic_work (id integer PRIMARY KEY)');
    const result = await transaction(pool, async client => {
      await client.query('INSERT INTO atomic_work VALUES (1)');
      return 'committed';
    });
    expect(result).toBe('committed');
    await expect(transaction(pool, async client => {
      await client.query('INSERT INTO atomic_work VALUES (2)');
      await client.query('INSERT INTO atomic_work VALUES (1)');
    })).rejects.toMatchObject({ code: '23505' });
    await transaction(pool, async client => { await client.query('INSERT INTO atomic_work VALUES (3)'); });
    expect((await pool.query('SELECT id FROM atomic_work ORDER BY id')).rows).toEqual([{ id: 1 }, { id: 3 }]);
  } finally { await pool.end(); }
});

it('keeps an older rolling revision ready after a newer additive migration', async () => {
  await database.pool.query("INSERT INTO pgmigrations (name, run_on) VALUES ('9999999999999_additive', now())");
  await expect(checkDatabase(database.pool)).resolves.toBeUndefined();
});

it('keeps fixture schemas independent and removes only the closed fixture schema', async () => {
  const other = await testDatabase();
  try {
    await other.pool.query('CREATE TABLE retained_fixture (id integer PRIMARY KEY)');
    await other.pool.query('INSERT INTO retained_fixture VALUES (7)');
    expect((await database.pool.query("SELECT to_regclass('retained_fixture') AS relation")).rows[0].relation).toBeNull();
  } finally { await other.close(); }
  expect((await database.pool.query('SELECT schema_name FROM information_schema.schemata WHERE schema_name = $1', [other.schema])).rows).toEqual([]);
  await expect(checkDatabase(database.pool)).resolves.toBeUndefined();
});
