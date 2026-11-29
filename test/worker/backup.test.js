import { describe, it, expect } from 'vitest';
import { call, register, env, fakeRecord, rid, counting } from './helpers.js';
import { VERSION, EXPORT_PAGE, EXPORT_MAX } from '../../src/api.js';
import { hmacHex, clientNet } from '../../src/util.js';
import { HOUR } from '../../src/limits.js';

const TOKEN = 'backup-token-for-tests-0123456789';
const withToken = { ...env, BACKUP_TOKEN: TOKEN, STATS_TOKEN: 'stats-token-for-tests-0123456789' };

/** @param {string | null} token @param {{ env?: any, ip?: string, query?: string, method?: string }} [o] */
function exp(token, o = {}) {
  const headers = token == null ? {} : { Authorization: `Bearer ${token}` };
  return call(o.method || 'GET', `/api/admin/export${o.query ?? '?table=users'}`, { env: o.env || withToken, ip: o.ip || '192.0.2.100', origin: null, headers });
}

/** The body as text (NDJSON is not a text/* type, so Response.text() would warn). @param {Response} res */
const body = async (res) => new TextDecoder().decode(await res.arrayBuffer());

/** The newest migration file, as the route should report it. */
const NEWEST = (env.TEST_MIGRATIONS ?? []).map((/** @type {any} */ m) => m.name).sort().pop();

/**
 * Every page of a table, following X-Zeropunch-Next; checks each page's row count against its body.
 * @param {string} table @param {number} limit @param {string} [ip]
 */
async function pullAll(table, limit, ip = '192.0.2.120') {
  const rows = [];
  let after = '';
  let pages = 0;
  for (;;) {
    const res = await exp(TOKEN, { ip, query: `?table=${table}&limit=${limit}${after ? `&after=${after}` : ''}` });
    expect(res.status).toBe(200);
    const text = await body(res);
    const lines = text ? text.replace(/\n$/, '').split('\n') : [];
    expect(Number(res.headers.get('X-Zeropunch-Rows'))).toBe(lines.length);
    expect(lines.length).toBeLessThanOrEqual(limit);
    rows.push(...lines.map((l) => JSON.parse(l)));
    pages++;
    const next = res.headers.get('X-Zeropunch-Next');
    if (!next) break;
    expect(next).toMatch(/^[0-9a-f.]+$/);
    expect(encodeURIComponent(next)).toBe(next);
    after = next;
  }
  return { rows, pages };
}

describe('GET /api/admin/export', () => {
  it('is a plain 404 like an unknown route without the secret, without or with a wrong token', async () => {
    const unknown = await call('GET', '/api/admin/nothing-here', { origin: null });
    const unknownBody = await unknown.text();
    for (const res of [
      await exp(TOKEN, { env }), // secret not set
      await exp(TOKEN, { env: { ...env, STATS_TOKEN: TOKEN } }), // the stats secret does not open it
      await exp(null),
      await exp('wrong-token'),
      await exp(`${TOKEN}x`),
      await exp(TOKEN.slice(0, -1)),
      await exp(withToken.STATS_TOKEN),
    ]) {
      expect(res.status).toBe(404);
      expect(await res.text()).toBe(unknownBody);
    }
    // a cookie session does not open it; other methods end like any unknown route
    const a = await register();
    expect((await call('GET', '/api/admin/export?table=users', { jar: a.jar, env: withToken })).status).toBe(404);
    expect((await call('POST', '/api/admin/export', { env: withToken, body: {}, headers: { Authorization: `Bearer ${TOKEN}` } })).status).toBe(404);
  });

  it('wrong tokens are limited per network (10 an hour), with a counter of its own', async () => {
    const ip = '192.0.2.101';
    for (let i = 0; i < 10; i++) expect((await exp(`nope${i}`, { ip })).status).toBe(404);
    expect((await exp(TOKEN, { ip })).status).toBe(404);
    expect((await exp(TOKEN, { ip: '192.0.2.102' })).status).toBe(200);
    // the statistics of that network are untouched (not the same counter)
    const stats = await call('GET', '/api/admin/stats', { env: withToken, ip, origin: null, headers: { Authorization: `Bearer ${withToken.STATS_TOKEN}` } });
    expect(stats.status).toBe(200);
    const k = (await hmacHex(env.PEPPER, `ip|${clientNet(ip)}`)).slice(0, 32);
    const win = Math.floor(Date.now() / HOUR) * HOUR;
    expect(Number((await env.DB.prepare('SELECT n FROM limits WHERE key = ? AND win = ?').bind(`bf|${k}`, win).first()).n)).toBe(10);
    expect(await env.DB.prepare('SELECT n FROM limits WHERE key = ? AND win = ? AND n > 0').bind(`sf|${k}`, win).first()).toBeNull();
  });

  it('no token and a wrong token do the same database work; the right one gives its unit back', async () => {
    const run = async (/** @type {string | null} */ token, /** @type {string} */ ip) => {
      const { env: e, c } = counting(withToken);
      const r = await exp(token, { ip, env: e });
      return { status: r.status, body: await body(r), sql: c.sql };
    };
    const none = await run(null, '192.0.2.104');
    const malformed = await run('', '192.0.2.105');
    const wrong = await run('wrong-token', '192.0.2.106');
    expect(none.sql.length).toBeGreaterThan(0);
    expect(malformed.sql).toEqual(none.sql);
    expect(wrong.sql).toEqual(none.sql);
    expect(new Set([none.status, malformed.status, wrong.status])).toEqual(new Set([404]));
    for (let i = 0; i < 12; i++) expect((await exp(TOKEN, { ip: '192.0.2.107' })).status).toBe(200);
  });

  it('checks table, limit and cursor only once the token is right', async () => {
    const ip = '192.0.2.108';
    for (const [query, error] of [
      ['', 'table'],
      ['?table=sessions', 'table'],
      ['?table=limits', 'table'],
      ['?table=users;DROP', 'table'],
      ['?table=users&limit=0', 'limit'],
      [`?table=users&limit=${EXPORT_MAX + 1}`, 'limit'],
      ['?table=users&limit=-1', 'limit'],
      ['?table=users&after=XYZ', 'cursor'],
      ['?table=users&after=ab.cd', 'cursor'],
      ['?table=records&after=abcd', 'cursor'],
      ["?table=records&after=ab.c'd", 'cursor'],
    ]) {
      const res = await exp(TOKEN, { ip, query });
      expect([query, res.status, await res.json()]).toEqual([query, 400, { error }]);
    }
    expect((await exp('wrong', { ip: '192.0.2.109', query: '?table=sessions' })).status).toBe(404);
  });

  it('headers and body: NDJSON, no-store, version, schema, rows', async () => {
    await register();
    const res = await exp(TOKEN, { ip: '192.0.2.110', query: `?table=users&limit=${EXPORT_MAX}` });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/x-ndjson');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Zeropunch-Version')).toBe(VERSION);
    expect(NEWEST).toMatch(/^\d{4}_.+\.sql$/);
    expect(res.headers.get('X-Zeropunch-Schema')).toBe(NEWEST);
    const text = await body(res);
    expect(text.endsWith('\n')).toBe(true);
    expect(Number(res.headers.get('X-Zeropunch-Rows'))).toBe(text.split('\n').length - 1);
    // every column exactly as stored
    const first = JSON.parse(text.split('\n')[0]);
    const stored = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(first.id).first();
    expect(first).toEqual(stored);
    expect(Object.keys(first)).toEqual(['id', 'auth', 'keys', 'keys_version', 'seq', 'created', 'last_seen', 'nrec']);
    expect(EXPORT_PAGE).toBe(2000);
  });

  it('pages over more rows than one page in both tables and gives back exactly the tables', async () => {
    const accounts = [];
    for (let i = 0; i < 4; i++) accounts.push(await register());
    for (const [i, a] of accounts.entries()) {
      for (let j = 0; j <= i; j++) await call('PUT', `/api/records/${rid()}`, { jar: a.jar, body: { data: fakeRecord(379, 'ABCD'[j]) } });
    }
    const users = (await env.DB.prepare('SELECT * FROM users ORDER BY id').all()).results;
    const records = (await env.DB.prepare('SELECT * FROM records ORDER BY user_id, id').all()).results;
    expect(users.length).toBeGreaterThanOrEqual(4);
    expect(records.length).toBeGreaterThanOrEqual(10);

    const u = await pullAll('users', 3);
    expect(u.rows).toEqual(users);
    expect(u.pages).toBe(Math.ceil(users.length / 3));
    const r = await pullAll('records', 3);
    expect(r.rows).toEqual(records);
    // a page size that divides the table: the last full page already says «done»
    const exact = await pullAll('records', records.length);
    expect(exact.pages).toBe(1);
    expect(exact.rows).toEqual(records);
    // the records cursor is `<user_id>.<id>` and continues right after that row
    const res = await exp(TOKEN, { ip: '192.0.2.121', query: '?table=records&limit=2' });
    const page = (await body(res)).trim().split('\n').map((l) => JSON.parse(l));
    expect(res.headers.get('X-Zeropunch-Next')).toBe(`${page[1].user_id}.${page[1].id}`);
    const res2 = await exp(TOKEN, { ip: '192.0.2.121', query: `?table=records&limit=1&after=${page[0].user_id}.${page[0].id}` });
    expect(JSON.parse(await body(res2))).toEqual(page[1]);
  });
});
