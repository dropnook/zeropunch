// The operator's backup end to end on the self-hosted server: GET /api/admin/export over real HTTP,
// a backup file in the format of scripts/backup-pull.sh, scripts/backup-restore.mjs into a fresh
// database, and the server started on it again. scripts/backup-pull.sh itself runs once for real.
import { describe, it, expect, afterAll } from 'vitest';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start, call, Jar, tempDir, removeTempDirs, PEPPER } from './helpers.js';
import { readConfig, ConfigError } from '../../server/config.js';
import { applyMigrations, openDatabase } from '../../server/d1.js';
import { VERSION } from '../../src/api.js';
import { solve } from '../../public/js/pow.js';
import { createAccount, passphraseKeys, unlock, encryptRecord, decryptRecord } from '../../public/js/crypto.js';

const FAST = { iterations: 1000 };
const TOKEN = 'backup-token-for-the-server-test';
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const RESTORE = join(ROOT, 'scripts/backup-restore.mjs');
const PULL = join(ROOT, 'scripts/backup-pull.sh');
const MIGRATIONS = join(ROOT, 'migrations');
const NEWEST = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort().pop();
const rid = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
const auth = { Authorization: `Bearer ${TOKEN}` };

afterAll(removeTempDirs);

/** @param {Awaited<ReturnType<typeof start>>} s */
async function pow(s) {
  const ch = (await call(s, 'GET', '/api/auth/challenge')).json();
  return { challenge: ch.challenge, nonce: (await solve(ch.challenge, ch.bits)).nonce };
}

/** Register through the API and write `n` records. @param {Awaited<ReturnType<typeof start>>} s @param {string} username @param {number} n */
async function account(s, username, n) {
  const passphrase = `${username}-eine-lange-passphrase`;
  const made = await createAccount(username, passphrase, FAST);
  const jar = new Jar();
  const res = await call(s, 'POST', '/api/auth/register', { jar, body: { username, auth: made.auth, keys: made.blob, pow: await pow(s) } });
  expect(res.status, res.text).toBe(200);
  const a = { username, passphrase, jar, key: made.key, notes: /** @type {Map<string, string>} */ (new Map()) };
  for (let i = 0; i < n; i++) await write(s, a, `note ${i}`);
  return a;
}

/** @param {Awaited<ReturnType<typeof start>>} s @param {Awaited<ReturnType<typeof account>>} a @param {string} note */
async function write(s, a, note) {
  const id = rid();
  const data = await encryptRecord(a.key, a.username, id, { v: 1, ts: Date.now(), note });
  const res = await call(s, 'PUT', `/api/records/${id}`, { jar: a.jar, body: { data } });
  expect(res.status, res.text).toBe(200);
  a.notes.set(id, note);
  return /** @type {number} */ (res.json().seq);
}

/**
 * The paging of scripts/backup-pull.sh: every page of one table, following X-Zeropunch-Next, each
 * page's row count checked; returns the rows as the file's lines and the server's headers.
 * @param {Awaited<ReturnType<typeof start>>} s @param {string} table @param {number} limit
 */
async function pullTable(s, table, limit) {
  /** @type {string[]} */
  const lines = [];
  let after = '';
  let pages = 0;
  let version = '';
  let schema = '';
  for (;;) {
    const res = await call(s, 'GET', `/api/admin/export?table=${table}&limit=${limit}&after=${after}`, { headers: auth });
    expect(res.status, res.text).toBe(200);
    const body = res.text ? res.text.replace(/\n$/, '').split('\n') : [];
    expect(Number(res.headers['x-zeropunch-rows'])).toBe(body.length);
    version = String(res.headers['x-zeropunch-version']);
    schema = String(res.headers['x-zeropunch-schema']);
    for (const l of body) lines.push(`{"t":"${table}","r":${l}}`);
    pages++;
    const next = res.headers['x-zeropunch-next'];
    if (!next) break;
    after = String(next);
  }
  return { lines, pages, version, schema };
}

/** The backup file as the pull script writes it. @param {string} file @param {any} meta @param {string[]} users @param {string[]} records */
function writeBackup(file, meta, users, records) {
  const header = { zeropunch_backup: 1, url: 'http://127.0.0.1', time: new Date().toISOString().slice(0, 19) + 'Z', ...meta, users: users.length, records: records.length };
  writeFileSync(file, gzipSync([JSON.stringify(header), ...users, ...records].join('\n') + '\n'));
}

/** Run the restore script. @param {string[]} args */
function restore(...args) {
  const r = spawnSync(process.execPath, [RESTORE, ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

/** Log in on a server and read every record back, decrypted. @param {Awaited<ReturnType<typeof start>>} s @param {{ username: string, passphrase: string }} a */
async function readBack(s, a) {
  const k = await passphraseKeys(a.username, a.passphrase, FAST.iterations);
  const jar = new Jar();
  const res = await call(s, 'POST', '/api/auth/login', { jar, body: { username: a.username, auth: k.auth } });
  if (res.status !== 200) return { status: res.status };
  const un = await unlock(res.json().keys, k.wrapKey, a.username);
  /** @type {Map<string, string>} */
  const notes = new Map();
  let since = 0;
  for (;;) {
    const got = (await call(s, 'GET', `/api/records?since=${since}`, { jar })).json();
    for (const r of got.records) notes.set(r.id, (await decryptRecord(un.key, a.username, r.id, r.data)).note);
    since = got.seq;
    if (!got.more) break;
  }
  return { status: 200, notes, jar, key: un.key, seq: (await call(s, 'GET', '/api/keys', { jar })).json().seq };
}

/** Both tables of a SQLite file, in key order. @param {string} file */
function tables(file) {
  const db = openDatabase(file);
  try {
    return {
      users: db.raw.prepare('SELECT * FROM users ORDER BY id').all(),
      records: db.raw.prepare('SELECT * FROM records ORDER BY user_id, id').all(),
    };
  } finally {
    db.close();
  }
}

describe('BACKUP_TOKEN in the server settings', () => {
  it('is passed through, checked like STATS_TOKEN, and never the same value', async () => {
    expect(readConfig({ PEPPER }).backupToken).toBe('');
    expect(readConfig({ PEPPER, BACKUP_TOKEN: 'tok' }).backupToken).toBe('tok');
    expect(() => readConfig({ PEPPER, BACKUP_TOKEN: 'with space' })).toThrow(/BACKUP_TOKEN/);
    expect(() => readConfig({ PEPPER, BACKUP_TOKEN: 'same', STATS_TOKEN: 'same' })).toThrow(ConfigError);
    expect(readFileSync(join(ROOT, '.env.example'), 'utf8')).toMatch(/^#BACKUP_TOKEN=$/m);
    expect(readFileSync(join(ROOT, '.dev.vars.example'), 'utf8')).toMatch(/^#BACKUP_TOKEN=$/m);
    expect(readFileSync(join(ROOT, 'wrangler.jsonc'), 'utf8')).toMatch(/BACKUP_TOKEN/);
  });

  it('without it the route is a 404; with it only the right token opens it', async () => {
    const off = await start({ STATS_TOKEN: TOKEN });
    try {
      expect((await call(off, 'GET', '/api/admin/export?table=users', { headers: auth })).status).toBe(404);
    } finally {
      await off.stop();
    }
    const on = await start({ BACKUP_TOKEN: TOKEN });
    try {
      const wrong = await call(on, 'GET', '/api/admin/export?table=users', { headers: { Authorization: 'Bearer wrong' } });
      expect([wrong.status, wrong.json()]).toEqual([404, { error: 'not_found' }]);
      const ok = await call(on, 'GET', '/api/admin/export?table=users', { headers: auth });
      expect(ok.status).toBe(200);
      expect(ok.headers['content-type']).toBe('application/x-ndjson');
      expect(ok.headers['cache-control']).toBe('no-store');
      expect(ok.headers).toMatchObject({ 'x-zeropunch-rows': '0', 'x-zeropunch-version': VERSION, 'x-zeropunch-schema': NEWEST });
      expect(ok.headers['x-zeropunch-next']).toBeUndefined();
      expect(ok.text).toBe('');
    } finally {
      await on.stop();
    }
  });
});

describe('round trip: accounts and records through the API, pulled page by page, restored, served again', () => {
  it('restores every account and record, drops records without account, keeps the counters consistent', async () => {
    const s = await start({ BACKUP_TOKEN: TOKEN });
    const dir = tempDir();
    /** @type {Awaited<ReturnType<typeof account>>[]} */
    let people;
    let late;
    let lateSeq;
    try {
      people = [await account(s, 'anna.backup', 5), await account(s, 'beat.backup', 3), await account(s, 'cleo.backup', 0)];
      const users = await pullTable(s, 'users', 2);
      expect(users.lines).toHaveLength(3);
      expect(users.pages).toBe(2);
      // between the two tables (a backup is not one snapshot): anna writes again, a new account appears
      lateSeq = await write(s, people[0], 'after the users page');
      late = await account(s, 'dora.backup', 2);
      const records = await pullTable(s, 'records', 2);
      expect(records.lines).toHaveLength(5 + 1 + 3 + 2);
      expect(records.pages).toBe(6);
      expect([users.version, users.schema]).toEqual([VERSION, NEWEST]);
      writeBackup(join(dir, 'b.ndjson.gz'), { version: users.version, schema: users.schema }, users.lines, records.lines);
    } finally {
      await s.stop();
    }

    // into a fresh database for the server
    const data = tempDir();
    const db = join(data, 'zeropunch.db');
    const r = restore(join(dir, 'b.ndjson.gz'), '--sqlite', db);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/accounts: 3, records: 9/);
    expect(r.out).toMatch(/records dropped \(their account is not in the backup\): 2/);
    expect(r.out).toMatch(/seq was raised to their records: 1;/);
    expect(statSync(db).size).toBeGreaterThan(0);
    // never into an existing database
    const again = restore(join(dir, 'b.ndjson.gz'), '--sqlite', db);
    expect(again.code).toBe(1);
    expect(again.err).toMatch(/exists and is not empty/);

    // the same rows as SQL, applied to an empty migrated database, give the same tables
    const sqlFile = join(dir, 'out.sql');
    expect(restore(join(dir, 'b.ndjson.gz'), '--sql', sqlFile).code).toBe(0);
    expect(statSync(sqlFile).mode & 0o777).toBe(0o600);
    const viaSql = join(tempDir(), 'via-sql.db');
    const d = openDatabase(viaSql);
    applyMigrations(d, MIGRATIONS);
    d.raw.exec(readFileSync(sqlFile, 'utf8'));
    d.close();
    expect(tables(viaSql)).toEqual(tables(db));
    expect(readdirSync(dir).filter((f) => f.includes('.restore-'))).toEqual([]);

    // the server on the restored database, with the same PEPPER
    const s2 = await start({ DATA_DIR: data });
    try {
      expect(s2.app.migrated).toEqual([]);
      for (const a of people) {
        const got = await readBack(s2, a);
        expect(got.status, a.username).toBe(200);
        expect(got.notes, a.username).toEqual(a.notes);
      }
      expect((await readBack(s2, late)).status).toBe(401);
      // seq: above the late record and above anything a device can have seen; a new write goes on from there
      const anna = await readBack(s2, people[0]);
      expect(anna.seq).toBeGreaterThan(lateSeq + 999_999);
      const next = await write(s2, { ...people[0], jar: /** @type {Jar} */ (anna.jar), key: anna.key }, 'after the restore');
      expect(next).toBe(anna.seq + 1);
      // nrec matches the records (the account can fill up to the limit, not less)
      const row = s2.app.db.raw.prepare('SELECT COUNT(*) AS n, SUM(nrec) AS s FROM users').get();
      expect(row).toEqual({ n: 3, s: 5 + 1 + 1 + 3 });
    } finally {
      await s2.stop();
    }
  });

  it('a backup of an older schema is loaded there and migrated; broken files are refused', async () => {
    const dir = tempDir();
    const uid = 'a'.repeat(64);
    const user = { id: uid, auth: 'b'.repeat(64), rec_auth: 'c'.repeat(64), keys: '{"v":1,"pass":{"iv":"x","ct":"y"},"rec":{"iv":"z","ct":"w"}}', keys_version: 1, seq: 1, created: 0, last_seen: 0 };
    const rec = { user_id: uid, id: '1'.repeat(32), seq: 1, data: "it's", written: 0 };
    const users = [`{"t":"users","r":${JSON.stringify(user)}}`];
    const records = [`{"t":"records","r":${JSON.stringify(rec)}}`];
    writeBackup(join(dir, 'old.gz'), { version: '2.3', schema: '0001_init.sql' }, users, records);
    const out = join(dir, 'old.db');
    const r = restore(join(dir, 'old.gz'), '--sqlite', out);
    expect(r.code, r.err).toBe(0);
    const t = tables(out);
    expect(t.users).toHaveLength(1);
    expect(Object.keys(t.users[0])).not.toContain('rec_auth');
    expect(t.users[0]).toMatchObject({ nrec: 1, keys: '{"v":1,"pass":{"iv":"x","ct":"y"}}' });
    expect(t.records[0].data).toBe("it's");
    // and as SQL (quotes escaped)
    expect(restore(join(dir, 'old.gz'), '--sql', join(dir, 'old.sql')).code).toBe(0);
    expect(readFileSync(join(dir, 'old.sql'), 'utf8')).toContain("'it''s'");

    const refused = (/** @type {string} */ name, /** @type {Buffer | string} */ content) => {
      writeFileSync(join(dir, name), content);
      const x = restore(join(dir, name), '--sqlite', join(dir, `${name}.db`));
      expect(x.code, name).toBe(1);
      expect(existsSync(join(dir, `${name}.db`)), name).toBe(false);
      return x.err;
    };
    const head = (/** @type {any} */ o) => JSON.stringify({ zeropunch_backup: 1, schema: NEWEST, users: 1, records: 0, ...o });
    expect(refused('newer.gz', gzipSync(`${head({ schema: '9999_future.sql' })}\n`))).toMatch(/does not know/);
    expect(refused('short.gz', gzipSync(`${head({ users: 2 })}\n${users[0].replace(',"rec_auth":"' + 'c'.repeat(64) + '"', '')}\n`))).toMatch(/header says 2/);
    expect(refused('cut.gz', gzipSync(`${head({})}\n${users[0]}\n`).subarray(0, 60))).toMatch(/failed/);
    expect(refused('other.gz', gzipSync('{"hello":1}\n'))).toMatch(/not a Zeropunch backup/);
    expect(refused('bad-table.gz', gzipSync(`${head({})}\n{"t":"sessions","r":{"hash":"x"}}\n`))).toMatch(/not a row of users or records/);
  });
});

/**
 * Run the pull script without blocking this process (the server under test answers from it).
 * @param {string[]} args @param {Record<string, string>} env
 * @returns {Promise<{ status: number, stdout: string, stderr: string }>}
 */
function pullScript(args, env) {
  return new Promise((resolve) => {
    execFile('bash', [PULL, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', ...env }, timeout: 60_000 }, (e, stdout, stderr) =>
      resolve({ status: e ? Number(/** @type {any} */ (e).code ?? 1) || 1 : 0, stdout, stderr }),
    );
  });
}

const hasShell = spawnSync('bash', ['-c', 'command -v curl && command -v gzip'], { encoding: 'utf8' }).status === 0;

describe.skipIf(!hasShell)('scripts/backup-pull.sh for real', () => {
  it('pulls page by page, writes a private file, keeps the newest, refuses an empty pull over good history', async () => {
    const s = await start({ BACKUP_TOKEN: TOKEN });
    const dir = tempDir();
    const tokenFile = join(tempDir(), 'token');
    writeFileSync(tokenFile, `${TOKEN}\n`);
    chmodSync(tokenFile, 0o600);
    const run = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ env = {}) =>
      pullScript(args, { ZEROPUNCH_URL: s.origin, ZEROPUNCH_TOKEN_FILE: tokenFile, ZEROPUNCH_BACKUP_DIR: dir, ...env });
    const oldHeader = (/** @type {number} */ n) => gzipSync(`${JSON.stringify({ zeropunch_backup: 1, users: n, records: 0 })}\n`);
    try {
      const anna = await account(s, 'anna.pull', 3);
      await account(s, 'beat.pull', 2);
      await account(s, 'cleo.pull', 1);
      writeFileSync(join(dir, 'zeropunch-2020-01-01-0000.ndjson.gz'), oldHeader(1));
      writeFileSync(join(dir, 'zeropunch-2020-01-02-0000.ndjson.gz'), oldHeader(1));
      writeFileSync(join(dir, 'zeropunch-notes.txt'), 'not ours');

      // wrong token: fails, writes and removes nothing
      const badToken = join(tempDir(), 'bad');
      writeFileSync(badToken, 'wrong-token');
      chmodSync(badToken, 0o600);
      const bad = await run([], { ZEROPUNCH_TOKEN_FILE: badToken });
      expect(bad.status).not.toBe(0);
      expect(bad.stderr).toMatch(/HTTP 404/);
      expect(readdirSync(dir).sort()).toEqual(['zeropunch-2020-01-01-0000.ndjson.gz', 'zeropunch-2020-01-02-0000.ndjson.gz', 'zeropunch-notes.txt']);

      const ok = await run(['--page', '2', '--keep', '2']);
      expect(ok.status, ok.stderr).toBe(0);
      expect(ok.stdout).toMatch(/3 accounts, 6 records/);
      const files = readdirSync(dir).sort();
      expect(files).toHaveLength(3);
      expect(files).toContain('zeropunch-2020-01-02-0000.ndjson.gz');
      expect(files).toContain('zeropunch-notes.txt');
      const name = /** @type {string} */ (files.find((f) => /^zeropunch-\d{4}-\d\d-\d\d-\d{4}\.ndjson\.gz$/.test(f) && !f.startsWith('zeropunch-2020')));
      expect(statSync(join(dir, name)).mode & 0o777).toBe(0o600);
      const lines = gunzipSync(readFileSync(join(dir, name))).toString('utf8').trimEnd().split('\n');
      const header = JSON.parse(lines[0]);
      expect(header).toMatchObject({ zeropunch_backup: 1, url: s.origin, version: VERSION, schema: NEWEST, users: 3, records: 6 });
      expect(header.time).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
      expect(lines.slice(1).map((l) => JSON.parse(l).t)).toEqual([...Array(3).fill('users'), ...Array(6).fill('records')]);
      expect(lines.slice(1).map((l) => JSON.parse(l).r)).toEqual([...tables(s.cfg.dbFile).users, ...tables(s.cfg.dbFile).records]);

      // the file restores, and the server runs on it
      const data = tempDir();
      const r = restore(join(dir, name), '--sqlite', join(data, 'zeropunch.db'));
      expect(r.code, r.err).toBe(0);
      const s2 = await start({ DATA_DIR: data });
      try {
        expect((await readBack(s2, anna)).notes).toEqual(anna.notes);
      } finally {
        await s2.stop();
      }
    } finally {
      await s.stop();
    }

    // an instance without accounts while the newest backup has some: refused, nothing removed
    const empty = await start({ BACKUP_TOKEN: TOKEN });
    try {
      const before = readdirSync(dir).sort();
      const run2 = (/** @type {string[]} */ args) => pullScript(['--url', empty.origin, '--token-file', tokenFile, '--dir', dir, '--keep', '1', ...args], {});
      const refused = await run2([]);
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toMatch(/no accounts/);
      expect(readdirSync(dir).sort()).toEqual(before);
      const forced = await run2(['--allow-empty']);
      expect(forced.status, forced.stderr).toBe(0);
      expect(readdirSync(dir).filter((f) => f.endsWith('.gz'))).toHaveLength(1);
    } finally {
      await empty.stop();
    }
  });

  it('never puts the token on a command line', () => {
    const script = readFileSync(PULL, 'utf8');
    for (const line of script.split('\n').filter((l) => /\bcurl\b/.test(l) && !l.trim().startsWith('#'))) expect(line).not.toMatch(/token/i);
    expect(script).toMatch(/-H "@\$work\/auth"/);
    expect(execFileSync('bash', ['-n', PULL]).toString()).toBe('');
  });
});
