// The self-hosted server end to end: real HTTP against server/app.js, which runs the Worker of
// src/index.js on a SQLite file. Client side: the app's own crypto and proof of work.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { start, call, Jar, removeTempDirs, PEPPER } from './helpers.js';
import { readConfig, ConfigError } from '../../server/config.js';
import { createApp } from '../../server/app.js';
import { SECURITY_HEADERS } from '../../src/headers.js';
import { DAY } from '../../src/limits.js';
import { solve } from '../../public/js/pow.js';
import { createAccount, passphraseKeys, unlock, encryptRecord, decryptRecord } from '../../public/js/crypto.js';

const FAST = { iterations: 1000 };
const rid = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
const publicFile = (/** @type {string} */ p) => readFileSync(new URL(`../../public/${p}`, import.meta.url));

/** @param {Awaited<ReturnType<typeof start>>} s @param {Record<string, string>} [headers] */
async function pow(s, headers) {
  const ch = (await call(s, 'GET', '/api/auth/challenge', { headers })).json();
  return { challenge: ch.challenge, nonce: (await solve(ch.challenge, ch.bits)).nonce };
}

afterAll(removeTempDirs);

describe('round trip: register, write, second device, retention, restart', () => {
  /** @type {Awaited<ReturnType<typeof start>>} */
  let s;
  beforeAll(async () => (s = await start()));
  afterAll(() => s.stop());

  const username = 'anna.docker';
  const passphrase = 'richtig-lange-passphrase';
  const id = rid();
  const ts = Date.now();

  it('registers with proof of work, writes a record, reads it on a second device', async () => {
    const made = await createAccount(username, passphrase, FAST);
    const jar = new Jar();
    let res = await call(s, 'POST', '/api/auth/register', { jar, body: { username, auth: made.auth, keys: made.blob, pow: await pow(s) } });
    expect(res.status, res.text).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, version: 1 });
    expect(res.headers['set-cookie']?.[0]).toMatch(/^__Host-zp=[\w-]+; Path=\/; Max-Age=10800000; HttpOnly; Secure; SameSite=Strict$/);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) expect(res.headers[k.toLowerCase()], k).toBe(v);

    // a spent challenge cannot be used again; without one nothing is registered
    res = await call(s, 'POST', '/api/auth/register', { body: { username: 'other.name', auth: made.auth, keys: made.blob } });
    expect(res.json()).toEqual({ error: 'pow_invalid' });

    const data = await encryptRecord(made.key, username, id, { v: 1, ts, note: 'docker' });
    res = await call(s, 'PUT', `/api/records/${id}`, { jar, body: { data } });
    expect(res.status, res.text).toBe(200);
    expect(res.json()).toEqual({ ok: true, seq: 1 });

    // the database holds neither the name nor the secrets
    const dump = JSON.stringify(s.app.db.raw.prepare('SELECT * FROM users').all());
    expect(dump).not.toContain(username);
    expect(dump).not.toContain(made.auth);
    expect(dump).toContain('"keys":"e1.');

    // second device: username + passphrase only
    const dev2 = new Jar();
    const k = await passphraseKeys(username, passphrase, FAST.iterations);
    res = await call(s, 'POST', '/api/auth/login', { jar: dev2, body: { username, auth: k.auth } });
    expect(res.status, res.text).toBe(200);
    const un = await unlock(res.json().keys, k.wrapKey, username);
    expect(un.fingerprint).toBe(made.fingerprint);
    const got = (await call(s, 'GET', '/api/records?since=0', { jar: dev2 })).json();
    expect(got).toMatchObject({ seq: 1, more: false });
    expect(got.records).toHaveLength(1);
    expect(await decryptRecord(un.key, username, id, got.records[0].data)).toMatchObject({ ts, note: 'docker' });

    // wrong passphrase, no session
    const wrong = await passphraseKeys(username, 'falsche-passphrase', FAST.iterations);
    expect((await call(s, 'POST', '/api/auth/login', { body: { username, auth: wrong.auth } })).status).toBe(401);
    expect((await call(s, 'GET', '/api/records')).status).toBe(401);
    // a write from another origin is refused
    expect((await call(s, 'PUT', `/api/records/${rid()}`, { jar, body: { data }, origin: 'http://evil.example' })).json()).toEqual({ error: 'origin' });
  });

  it("today's retention run keeps the account and its record", async () => {
    await s.app.runScheduled();
    const k = await passphraseKeys(username, passphrase, FAST.iterations);
    const jar = new Jar();
    expect((await call(s, 'POST', '/api/auth/login', { jar, body: { username, auth: k.auth } })).status).toBe(200);
    expect((await call(s, 'GET', '/api/records', { jar })).json().records).toHaveLength(1);
  });

  it('the data survives a restart; another PEPPER is refused', async () => {
    const dataDir = s.cfg.dataDir;
    await s.stop();
    expect(() => createApp(readConfig({ PEPPER: `${PEPPER}-changed`, DATA_DIR: dataDir }))).toThrow(ConfigError);
    expect(() => createApp(readConfig({ PEPPER: `${PEPPER}-changed`, DATA_DIR: dataDir }))).toThrow(/not the one this database was created with/);
    s = await start({ DATA_DIR: dataDir });
    expect(s.app.migrated).toEqual([]);
    const k = await passphraseKeys(username, passphrase, FAST.iterations);
    const jar = new Jar();
    const res = await call(s, 'POST', '/api/auth/login', { jar, body: { username, auth: k.auth } });
    expect(res.status, res.text).toBe(200);
    const un = await unlock(res.json().keys, k.wrapKey, username);
    const got = (await call(s, 'GET', '/api/records', { jar })).json();
    expect(await decryptRecord(un.key, username, id, got.records[0].data)).toMatchObject({ ts, note: 'docker' });
  });

  it('a retention run 14 months later deletes the unused account with everything in it', async () => {
    await s.app.runScheduled(Date.now() + 420 * DAY);
    const n = (/** @type {string} */ t) => s.app.db.raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()?.n;
    expect([n('users'), n('records'), n('sessions')]).toEqual([0, 0, 0]);
    const k = await passphraseKeys(username, passphrase, FAST.iterations);
    expect((await call(s, 'POST', '/api/auth/login', { body: { username, auth: k.auth } })).status).toBe(401);
  });

  it('a body over the API limit is refused, with or without a Content-Length', async () => {
    const body = { username: 'x'.repeat(9000), auth: 'A'.repeat(43) };
    expect((await call(s, 'POST', '/api/auth/login', { body })).json()).toEqual({ error: 'too_large' });
    const chunked = await call(s, 'POST', '/api/auth/login', { body, headers: { 'Content-Length': '', 'Transfer-Encoding': 'chunked' } });
    expect([chunked.status, chunked.json()]).toEqual([413, { error: 'too_large' }]);
    expect((await call(s, 'GET', '/api/auth/challenge')).status).toBe(200);
  });

  it('operator statistics: 404 without STATS_TOKEN', async () => {
    expect((await call(s, 'GET', '/api/admin/stats', { headers: { Authorization: 'Bearer x' } })).status).toBe(404);
  });
});

describe('static files as Workers Static Assets serves them', () => {
  /** @type {Awaited<ReturnType<typeof start>>} */
  let s;
  beforeAll(async () => (s = await start()));
  afterAll(() => s.stop());

  it('/ is the app, with the headers of public/_headers', async () => {
    const res = await call(s, 'GET', '/');
    expect(res.status).toBe(200);
    expect(res.text).toBe(publicFile('index.html').toString('utf8'));
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(res.headers['cache-control']).toBe('no-cache');
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) expect(res.headers[k.toLowerCase()], k).toBe(v);
  });

  it('every file of public/ is served with the security headers; the control files are not', async () => {
    const paths = [...s.app.assets.files.keys()];
    expect(paths.length).toBeGreaterThan(80);
    expect(paths).not.toContain('/_headers');
    for (const p of paths.filter((x) => x !== '/index.html')) {
      const res = await call(s, 'GET', p);
      expect(res.status, p).toBe(200);
      expect(res.headers['content-security-policy'], p).toBe(SECURITY_HEADERS['Content-Security-Policy']);
      expect(res.headers['x-content-type-options'], p).toBe('nosniff');
      expect(Number(res.headers['content-length']), p).toBe(publicFile(p.slice(1)).length);
    }
    for (const p of ['/_headers', '/_redirects']) expect((await call(s, 'GET', p)).status, p).toBe(404);
    const js = await call(s, 'GET', '/js/app.js');
    expect(js.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(js.headers['cache-control']).toBe('public, max-age=0, must-revalidate');
    expect((await call(s, 'GET', '/sw.js')).headers['cache-control']).toBe('no-cache');
    expect((await call(s, 'GET', '/manifest.webmanifest')).headers['content-type']).toBe('application/manifest+json');
    expect((await call(s, 'GET', '/icons/icon-192.png')).headers['content-type']).toBe('image/png');
  });

  it('html handling: /index.html and /index redirect to /, query kept', async () => {
    for (const [from, to] of [['/index.html', '/'], ['/index', '/'], ['/index.html?x=1', '/?x=1'], ['//sw.js', '/sw.js'], ['/sw%2ejs', '/sw.js']]) {
      const res = await call(s, 'GET', from);
      expect(res.status, from).toBe(307);
      expect(res.headers.location, from).toBe(to);
      expect(res.headers['x-frame-options'], from).toBe('DENY');
    }
  });

  it('public/_redirects: /about and /nfc-video lead to the product site', async () => {
    for (const from of ['/about', '/about/', '/about/de/x']) {
      const res = await call(s, 'GET', from);
      expect(res.status, from).toBe(302);
      expect(res.headers.location, from).toBe('https://zeropunch.dropnook.app/');
    }
    expect((await call(s, 'GET', '/nfc-video')).headers.location).toBe('https://zeropunch.dropnook.app/de/#nfc-video');
    expect((await call(s, 'GET', '/about?x=1')).headers.location).toBe('https://zeropunch.dropnook.app/?x=1');
  });

  it('no SPA fallback: unknown paths are an empty 404 from the Worker, other methods 405', async () => {
    for (const p of ['/nope', '/js/', '/js', '/sw.js/', '/SW.js', '/%2e%2e/package.json', '/..%2fpackage.json', '/%zz', '/apix']) {
      const res = await call(s, 'GET', p);
      expect(res.status, p).toBe(404);
      expect(res.text, p).toBe('');
      expect(res.headers['content-security-policy'], p).toBe(SECURITY_HEADERS['Content-Security-Policy']);
    }
    let res = await call(s, 'POST', '/nope');
    expect([res.status, res.text, res.headers.allow]).toEqual([405, 'Method Not Allowed', 'GET, HEAD']);
    res = await call(s, 'POST', '/sw.js');
    expect([res.status, res.text]).toEqual([405, '']);
  });

  it('ETag: an unchanged file is answered with 304; HEAD has no body', async () => {
    const first = await call(s, 'GET', '/app.css');
    const etag = String(first.headers.etag);
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    for (const v of [etag, `W/${etag}`, `"x", ${etag}`]) {
      const res = await call(s, 'GET', '/app.css', { headers: { 'If-None-Match': v } });
      expect([res.status, res.text, res.headers.etag], v).toEqual([304, '', etag]);
    }
    expect((await call(s, 'GET', '/app.css', { headers: { 'If-None-Match': '"other"' } })).status).toBe(200);
    const head = await call(s, 'HEAD', '/app.css');
    expect([head.status, head.text, Number(head.headers['content-length'])]).toEqual([200, '', publicFile('app.css').length]);
  });

  it('only /api goes to the API', async () => {
    for (const p of ['/api', '/api/', '/api/nope']) {
      const res = await call(s, 'GET', p);
      expect([res.status, res.json()], p).toEqual([404, { error: 'not_found' }]);
      expect(res.headers['cache-control'], p).toBe('no-store');
    }
    expect((await call(s, 'GET', '/api/../sw.js')).headers['content-type']).toBe('text/javascript; charset=utf-8');
  });
});

describe('https and the client address', () => {
  /** @type {Awaited<ReturnType<typeof start>>} */
  let direct;
  /** @type {Awaited<ReturnType<typeof start>>} */
  let proxied;
  /** @type {Awaited<ReturnType<typeof start>>} */
  let proxied2;
  beforeAll(async () => {
    direct = await start();
    proxied = await start({ TRUST_PROXY: '1' });
    proxied2 = await start({ TRUST_PROXY: '2' });
  });
  afterAll(() => Promise.all([direct.stop(), proxied.stop(), proxied2.stop()]));

  const HOST = 'punch.example';
  const viaProxy = { Host: HOST, 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '203.0.113.7' };

  /** Log in as a fresh account and ask /api/net which address the server saw. @param {typeof direct} s @param {Record<string,string>} headers @param {string} origin */
  async function seenIp(s, headers, origin) {
    const username = `ip.${rid().slice(0, 12)}`;
    const made = await createAccount(username, 'eine-lange-passphrase', FAST);
    const jar = new Jar();
    const reg = await call(s, 'POST', '/api/auth/register', { jar, origin, headers, body: { username, auth: made.auth, keys: made.blob, pow: await pow(s, headers) } });
    expect(reg.status, reg.text).toBe(200);
    return (await call(s, 'GET', '/api/net', { jar, headers })).json().ip;
  }

  it('without TRUST_PROXY the API answers plain http on localhost only, whatever the headers claim', async () => {
    expect((await call(direct, 'GET', '/api/auth/challenge')).status).toBe(200);
    expect((await call(direct, 'GET', '/api/auth/challenge', { headers: { Host: 'localhost:8080' } })).status).toBe(200);
    for (const headers of [{ Host: HOST }, viaProxy, { Host: HOST, 'X-Forwarded-Host': 'localhost' }, { ...viaProxy, Forwarded: 'proto=https;host=localhost' }]) {
      const res = await call(direct, 'GET', '/api/auth/challenge', { headers });
      expect([res.status, res.json()], JSON.stringify(headers)).toEqual([403, { error: 'https_required' }]);
    }
    // the static app is still served (it cannot do anything without the API)
    expect((await call(direct, 'GET', '/', { headers: { Host: HOST } })).status).toBe(200);
  });

  it('a path cannot pose as the host', async () => {
    const res = await call(direct, 'GET', '//localhost/api/auth/challenge', { headers: { Host: HOST } });
    expect(res.status).toBe(404);
    expect(res.text).toBe('');
    for (const Host of ['evil.example/x', 'user@localhost', 'a b', '[::1']) {
      expect((await call(direct, 'GET', '/api/auth/challenge', { headers: { Host } })).status, Host).toBe(400);
    }
  });

  it('with TRUST_PROXY=1 the proxy decides: https only when it says so', async () => {
    expect((await call(proxied, 'GET', '/api/auth/challenge', { headers: viaProxy })).status).toBe(200);
    for (const proto of ['http', 'HTTP', 'wss', '']) {
      const res = await call(proxied, 'GET', '/api/auth/challenge', { headers: { ...viaProxy, 'X-Forwarded-Proto': proto } });
      expect(res.json(), proto).toEqual({ error: 'https_required' });
    }
    // what a client put in front of the proxy's own entry does not count
    const spoof = await call(proxied, 'GET', '/api/auth/challenge', { headers: { ...viaProxy, 'X-Forwarded-Proto': 'https, http' } });
    expect(spoof.json()).toEqual({ error: 'https_required' });
    // the health check inside the container still works: plain http on 127.0.0.1
    expect((await call(proxied, 'GET', '/api/auth/challenge')).status).toBe(200);
  });

  it('with TRUST_PROXY=1 writes need the https origin of the public host', async () => {
    const body = { username: 'nobody.here', auth: 'A'.repeat(43) };
    const login = (/** @type {string} */ origin) => call(proxied, 'POST', '/api/auth/login', { headers: viaProxy, origin, body });
    expect((await login(`https://${HOST}`)).json()).toEqual({ error: 'login_failed' });
    expect((await login(`http://${HOST}`)).json()).toEqual({ error: 'origin' });
    expect((await login(proxied.origin)).json()).toEqual({ error: 'origin' });
    // the proxy may also name the public host itself
    const res = await call(proxied, 'POST', '/api/auth/login', { headers: { ...viaProxy, Host: '127.0.0.1:8080', 'X-Forwarded-Host': HOST }, origin: `https://${HOST}`, body });
    expect(res.json()).toEqual({ error: 'login_failed' });
  });

  it('the client address: the connection by default, never a header the client sent', async () => {
    const lies = { 'CF-Connecting-IP': '198.51.100.1', 'X-Forwarded-For': '198.51.100.2', 'X-Real-IP': '198.51.100.3' };
    expect(await seenIp(direct, lies, direct.origin)).toBe('127.0.0.1');
  });

  it('the client address with TRUST_PROXY: the entry the proxy itself appended', async () => {
    const origin = `https://${HOST}`;
    const ip = (/** @type {typeof direct} */ s, /** @type {string} */ xff) =>
      seenIp(s, { ...viaProxy, 'CF-Connecting-IP': '198.51.100.1', 'X-Forwarded-For': xff }, origin);
    expect(await ip(proxied, '203.0.113.7')).toBe('203.0.113.7');
    expect(await ip(proxied, '198.51.100.2, 203.0.113.7')).toBe('203.0.113.7');
    expect(await ip(proxied, '2001:db8::1')).toBe('2001:db8::1');
    expect(await ip(proxied, 'not-an-address')).toBe('127.0.0.1');
    expect(await ip(proxied2, '198.51.100.2, 203.0.113.7, 10.0.0.2')).toBe('203.0.113.7');
    expect(await ip(proxied2, '203.0.113.7')).toBe('203.0.113.7');
  });

  it('the registration limit counts per address seen this way', async () => {
    const s = await start({ TRUST_PROXY: '1', REG_PER_IP_DAY: '1' });
    try {
      const reg = async (/** @type {string} */ xff) => {
        const headers = { ...viaProxy, 'X-Forwarded-For': xff };
        const username = `lim.${rid().slice(0, 12)}`;
        const made = await createAccount(username, 'eine-lange-passphrase', FAST);
        return (await call(s, 'POST', '/api/auth/register', { origin: `https://${HOST}`, headers, body: { username, auth: made.auth, keys: made.blob, pow: await pow(s, headers) } })).status;
      };
      expect(await reg('203.0.113.50')).toBe(200);
      expect(await reg('203.0.113.50')).toBe(429);
      // a made-up first entry does not give a new budget
      expect(await reg('198.51.100.99, 203.0.113.50')).toBe(429);
      expect(await reg('203.0.113.51')).toBe(200);
    } finally {
      await s.stop();
    }
  });
});

describe('operator statistics with STATS_TOKEN', () => {
  it('answers with counts and the database size', async () => {
    const s = await start({ STATS_TOKEN: 'stats-token-for-the-test' });
    try {
      expect((await call(s, 'GET', '/api/admin/stats', { headers: { Authorization: 'Bearer wrong' } })).status).toBe(404);
      const res = await call(s, 'GET', '/api/admin/stats', { headers: { Authorization: 'Bearer stats-token-for-the-test' } });
      expect(res.status).toBe(200);
      const body = res.json();
      expect(body).toMatchObject({ users: 0, records: 0, sessions: 0, registrationsToday: 0 });
      expect(body.dbSizeBytes).toBeGreaterThan(4096);
    } finally {
      await s.stop();
    }
  });
});
