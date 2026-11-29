// The D1 shim of the self-hosted server (server/d1.js) against a temp SQLite file: the result shapes
// src/ relies on, and the server's own database modules running on it.
import { describe, it, expect, afterAll, beforeEach } from 'vitest';
import { join } from 'node:path';
import { readdirSync, writeFileSync } from 'node:fs';
import { openDatabase, applyMigrations } from '../../server/d1.js';
import { limits, hitCount, hit, unhit, count, take, DAY, utcDay } from '../../src/limits.js';
import { runRetention, hasGoneTable, RETENTION_DAYS, SETTINGS_ID } from '../../src/retention.js';
import { tempDir, removeTempDirs } from './helpers.js';

const MIGRATIONS = new URL('../../migrations/', import.meta.url).pathname;

/** @type {import('../../server/d1.js').Database} */
let db;
/** @type {string} */
let file;
beforeEach(() => {
  file = join(tempDir(), 'test.db');
  db = openDatabase(file);
  applyMigrations(db, MIGRATIONS);
});
afterAll(removeTempDirs);

describe('migrations', () => {
  it('are applied once, in order, and tracked like wrangler does (d1_migrations)', async () => {
    const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
    const { results } = await db.prepare('SELECT id, name FROM d1_migrations ORDER BY id').all();
    expect(results.map((r) => r.name)).toEqual(files);
    expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
    // the schema of the last migration is there: no rec_auth column, a gone_sessions table
    const cols = (await db.prepare("SELECT name FROM pragma_table_info('users')").all()).results.map((r) => r.name);
    expect(cols).toEqual(['id', 'auth', 'keys', 'keys_version', 'seq', 'created', 'last_seen', 'nrec']);
    expect(await hasGoneTable(db)).toBe(true);
  });

  it('a fresh file gets them all; a failing migration leaves no trace', () => {
    const fresh = openDatabase(join(tempDir(), 'fresh.db'));
    expect(applyMigrations(fresh, MIGRATIONS)).toHaveLength(readdirSync(MIGRATIONS).length);
    fresh.close();
    const bad = openDatabase(':memory:');
    const dir = tempDir();
    writeFileSync(join(dir, '0001_ok.sql'), 'CREATE TABLE a (x INTEGER);');
    writeFileSync(join(dir, '0002_bad.sql'), 'CREATE TABLE b (x INTEGER); INSERT INTO nope VALUES (1);');
    expect(() => applyMigrations(bad, dir)).toThrow(/0002_bad\.sql failed.*no such table: nope/);
    const tables = bad.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('a', 'b')").all();
    expect(tables.map((t) => t.name)).toEqual(['a']);
    expect(bad.raw.prepare('SELECT name FROM d1_migrations').all().map((r) => r.name)).toEqual(['0001_ok.sql']);
    bad.close();
  });
});

describe('prepare / bind / first / all / run', () => {
  it('first(): a plain row object, one column, or null', async () => {
    await db.prepare('INSERT INTO limits (key, win, n) VALUES (?1, ?2, ?3)').bind('a', 10, 7).run();
    const row = await db.prepare('SELECT key, win, n FROM limits WHERE key = ?1').bind('a').first();
    expect(row).toEqual({ key: 'a', win: 10, n: 7 });
    expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
    expect(await db.prepare('SELECT n FROM limits WHERE key = ?').bind('a').first('n')).toBe(7);
    expect(await db.prepare('SELECT n FROM limits WHERE key = ?1').bind('none').first()).toBeNull();
    expect(await db.prepare('SELECT n FROM limits WHERE key = ?1').bind('none').first('n')).toBeNull();
    await expect(db.prepare('SELECT n FROM limits').first('nope')).rejects.toThrow(/Column not found/);
    // without bind()
    expect(await db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'users'").first()).toEqual({ ok: 1 });
  });

  it('all() and run(): { results, success, meta } with the number of changed rows', async () => {
    const ins = await db.prepare('INSERT INTO limits (key, win, n) VALUES (?1, ?2, 1), (?3, ?2, 1)').bind('a', 5, 'b').run();
    expect(ins).toMatchObject({ success: true, results: [], meta: { changes: 2, changed_db: true } });
    expect(ins.meta.last_row_id).toBeGreaterThan(0);
    const sel = await db.prepare('SELECT key FROM limits ORDER BY key').all();
    expect(sel.results).toEqual([{ key: 'a' }, { key: 'b' }]);
    expect(sel.meta.changes).toBe(0);
    expect(sel.meta.changed_db).toBe(false);
    expect((await db.prepare('UPDATE limits SET n = n + 1 WHERE win = ?1').bind(5).run()).meta.changes).toBe(2);
    expect((await db.prepare('UPDATE limits SET n = 0 WHERE key = ?1').bind('zzz').run()).meta.changes).toBe(0);
    expect((await db.prepare('DELETE FROM limits').run()).meta.changes).toBe(2);
    expect(sel.meta.size_after).toBeGreaterThan(4096);
    expect(JSON.parse(JSON.stringify(sel.meta)).size_after).toBe(sel.meta.size_after);
  });

  it('RETURNING gives rows and counts the change; ON CONFLICT DO NOTHING gives neither', async () => {
    const st = () => db.prepare('INSERT INTO pow_used (id, expires) VALUES (?1, ?2) ON CONFLICT (id) DO NOTHING RETURNING id').bind('ch1', 99);
    expect(await st().first()).toEqual({ id: 'ch1' });
    expect(await st().first()).toBeNull();
    const again = await st().run();
    expect(again.results).toEqual([]);
    expect(again.meta.changes).toBe(0);
    const up = await db.prepare('UPDATE pow_used SET expires = expires + 1 WHERE id = ?1 RETURNING expires').bind('ch1').all();
    expect(up.results).toEqual([{ expires: 100 }]);
    expect(up.meta.changes).toBe(1);
  });

  it('numbered parameters can repeat and come in any order; a statement can be bound again', async () => {
    const st = db.prepare('SELECT ?2 AS b, ?1 AS a, ?2 AS b2');
    expect(await st.bind('A', 'B').first()).toEqual({ b: 'B', a: 'A', b2: 'B' });
    expect(await st.bind('X', 'Y').first()).toEqual({ b: 'Y', a: 'X', b2: 'Y' });
    expect(await db.prepare('SELECT ?1 AS t, ?2 AS f, ?3 AS n, ?4 AS x').bind(true, false, null, 1.5).first()).toEqual({ t: 1, f: 0, n: null, x: 1.5 });
    expect(() => db.prepare('SELECT ?1 AS a').bind(undefined)).toThrow(/D1_TYPE_ERROR/);
  });

  it('errors carry the SQLite message (src/api.js matches on it)', async () => {
    await expect(db.prepare('SELECT 1 FROM no_such_table').first()).rejects.toThrow(/no such table: no_such_table/);
    await expect(db.prepare('INSERT INTO sessions (hash) VALUES (?1)').bind('h').run()).rejects.toThrow(/NOT NULL constraint failed: sessions\.user_id/);
  });
});

describe('batch and exec', () => {
  it('batch(): one result per statement, each seeing the ones before it', async () => {
    await db.prepare("INSERT INTO users (id, auth, keys, created, last_seen) VALUES ('u1', 'a', 'k', 0, 0)").run();
    const out = await db.batch([
      db.prepare('UPDATE users SET seq = seq + 1 WHERE id = ?1').bind('u1'),
      db.prepare("INSERT INTO records (user_id, id, seq, data, written) VALUES (?1, 'r1', (SELECT seq FROM users WHERE id = ?1), 'd', 0)").bind('u1'),
      db.prepare('SELECT seq FROM users WHERE id = ?1').bind('u1'),
      db.prepare('DELETE FROM records WHERE user_id = ?1').bind('nobody'),
    ]);
    expect(out).toHaveLength(4);
    expect(out.map((r) => r.meta.changes)).toEqual([1, 1, 0, 0]);
    expect(out[2].results).toEqual([{ seq: 1 }]);
    expect(await db.prepare("SELECT seq FROM records WHERE id = 'r1'").first('seq')).toBe(1);
    expect(await db.batch([])).toEqual([]);
  });

  it('batch() is one transaction: a failing statement undoes the ones before it', async () => {
    await expect(
      db.batch([
        db.prepare('INSERT INTO limits (key, win, n) VALUES (?1, 1, 1)').bind('kept?'),
        db.prepare('INSERT INTO no_such_table VALUES (1)'),
      ]),
    ).rejects.toThrow(/no such table/);
    expect(await db.prepare('SELECT COUNT(*) AS n FROM limits').first('n')).toBe(0);
    // … and the database is usable again (no transaction left open)
    await db.batch([db.prepare('INSERT INTO limits (key, win, n) VALUES (?1, 1, 1)').bind('next')]);
    expect(await db.prepare('SELECT COUNT(*) AS n FROM limits').first('n')).toBe(1);
  });

  it('exec() runs several statements', async () => {
    const r = await db.exec("INSERT INTO limits (key, win, n) VALUES ('x', 1, 1); INSERT INTO limits (key, win, n) VALUES ('y', 1, 1);");
    expect(r.count).toBe(2);
    expect(await db.prepare('SELECT COUNT(*) AS n FROM limits').first('n')).toBe(2);
  });
});

describe("the server's own database code on the shim", () => {
  it('rate-limit counters (src/limits.js)', async () => {
    const L = limits({});
    const now = Date.now();
    expect(await hitCount(db, 'id1', L.regPerIp, now)).toBe(1);
    expect(await hitCount(db, 'id1', L.regPerIp, now)).toBe(2);
    expect(await count(db, 'id1', L.regPerIp, now)).toBe(2);
    await unhit(db, 'id1', L.regPerIp, now);
    expect(await count(db, 'id1', L.regPerIp, now)).toBe(1);
    const two = { name: 'tt', max: 2, win: DAY };
    expect([await take(db, 'x', two, now), await take(db, 'x', two, now), await take(db, 'x', two, now)]).toEqual([true, true, false]);
    expect(await count(db, 'x', two, now)).toBe(2);
    expect(await hit(db, 'y', two, now)).toBe(false);
    // parallel hits get distinct numbers
    const ns = await Promise.all(Array.from({ length: 20 }, () => hitCount(db, 'par', L.regPerIp, now)));
    expect(ns.sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it('retention (src/retention.js): old records and idle accounts go, the rest stays', async () => {
    const now = Date.now();
    const today = utcDay(now);
    const old = today - (RETENTION_DAYS + 2) * DAY;
    await db.batch([
      db.prepare("INSERT INTO users (id, auth, keys, created, last_seen, nrec) VALUES ('active', 'a', 'k', 0, ?1, 3)").bind(today),
      db.prepare("INSERT INTO users (id, auth, keys, created, last_seen, nrec) VALUES ('idle', 'a', 'k', 0, ?1, 1)").bind(today - 100 * DAY),
      db.prepare("INSERT INTO records (user_id, id, seq, data, written) VALUES ('active', 'new', 1, 'd', ?1)").bind(today),
      db.prepare("INSERT INTO records (user_id, id, seq, data, written) VALUES ('active', 'old', 2, 'd', ?1)").bind(old),
      db.prepare("INSERT INTO records (user_id, id, seq, data, written) VALUES ('active', ?2, 3, 'd', ?1)").bind(old, SETTINGS_ID),
      db.prepare("INSERT INTO records (user_id, id, seq, data, written) VALUES ('idle', 'x', 1, 'd', ?1)").bind(today - 100 * DAY),
      db.prepare("INSERT INTO sessions (hash, user_id, expires, touched) VALUES ('s-idle', 'idle', ?1, 0)").bind(now - DAY),
      db.prepare("INSERT INTO sessions (hash, user_id, expires, touched) VALUES ('s-active', 'active', ?1, 0)").bind(now + DAY),
      db.prepare("INSERT INTO limits (key, win, n) VALUES ('stale', ?1, 1)").bind(now - 3 * DAY),
    ]);
    const r = await runRetention(db, now);
    expect(r).toEqual({ records: 2, users: 1, sessions: 1, limits: 1, pow: 0, gone: 1, goneExpired: 0, goneTable: true });
    expect((await db.prepare('SELECT id FROM records ORDER BY id').all()).results.map((x) => x.id)).toEqual([SETTINGS_ID, 'new']);
    expect(await db.prepare("SELECT nrec FROM users WHERE id = 'active'").first('nrec')).toBe(2);
    expect((await db.prepare('SELECT hash FROM gone_sessions').all()).results).toEqual([{ hash: 's-idle' }]);
  });
});

describe('the file', () => {
  it('keeps the data across a close; one file at rest (no WAL)', async () => {
    await db.prepare("INSERT INTO limits (key, win, n) VALUES ('persist', 1, 42)").run();
    expect(db.raw.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'delete' });
    db.close();
    const dir = join(file, '..');
    expect(readdirSync(dir)).toEqual(['test.db']);
    db = openDatabase(file);
    expect(await db.prepare("SELECT n FROM limits WHERE key = 'persist'").first('n')).toBe(42);
    expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
  });
});
