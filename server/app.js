// Zeropunch on Node: runs the Worker of src/index.js unchanged. This file gives it what Cloudflare
// gives it there: Request/Response over HTTP, `env.DB` (SQLite file, server/d1.js), `env.ASSETS`
// (public/, server/assets.js), the secrets and variables, the client address and the daily run.

import http from 'node:http';
import { createHmac } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import worker from '../src/index.js';
import { withSecurityHeaders } from '../src/headers.js';
import { loadAssets } from './assets.js';
import { ConfigError } from './config.js';
import { applyMigrations, openDatabase } from './d1.js';

/** When the daily retention runs (UTC): the Cron Trigger of wrangler.jsonc; a unit test keeps both equal. */
export const RETENTION_CRON = '17 3 * * *';

/** A host name or address with an optional port, nothing else (no path, no user). */
const HOST = /^(?:[A-Za-z0-9._-]+|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/;

/** The next time (ms) the daily cron is due after `now`. @param {number} now @param {string} [cron] «minute hour * * *» */
export function nextRun(now, cron = RETENTION_CRON) {
  const [minute, hour] = cron.split(' ').map(Number);
  const d = new Date(now);
  d.setUTCHours(hour, minute, 0, 0);
  if (d.getTime() <= now) d.setUTCDate(d.getUTCDate() + 1);
  return d.getTime();
}

/**
 * Refuse to run on a database that belongs to another PEPPER: every account id and auth hash in it
 * depends on the secret, so with a different one nobody could log in and, weeks later, the retention
 * would delete the accounts as unused. A keyed check value is stored on the first start.
 * @param {import('./d1.js').Database} db @param {string} pepper
 */
function checkPepper(db, pepper) {
  const raw = db.raw;
  raw.exec('CREATE TABLE IF NOT EXISTS selfhost_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const mark = createHmac('sha256', pepper).update('zeropunch self-host pepper check').digest('hex');
  const row = raw.prepare("SELECT value FROM selfhost_meta WHERE key = 'pepper_check'").get();
  if (!row) raw.prepare("INSERT INTO selfhost_meta (key, value) VALUES ('pepper_check', ?)").run(mark);
  else if (row.value !== mark) {
    throw new ConfigError(
      'PEPPER is not the one this database was created with. With another PEPPER nobody can log in.\n' +
        'Put the original value back into .env. (Only if you really want to start empty: remove the database.)',
    );
  }
}

/**
 * The value a trusted proxy chain put into an X-Forwarded-* header: with `hops` proxies of our own in
 * front, the last `hops` entries were written by them, so the entry `hops` from the right is the
 * first one a client could not make up.
 * @param {http.IncomingMessage} req @param {string} name lower case @param {number} hops
 */
function forwarded(req, name, hops) {
  if (!hops) return '';
  const list = (req.headersDistinct[name] || [])
    .join(',')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length ? list[Math.max(0, list.length - hops)] : '';
}

/**
 * Node request → the Request the Worker would get from Cloudflare.
 *
 * - URL: plain http, as the connection is. Only with TRUST_PROXY it is https when the reverse proxy
 *   says so (X-Forwarded-Proto). The API's own rule «https, or plain http on localhost» (src/api.js)
 *   stays as it is and judges this URL.
 * - CF-Connecting-IP (the rate limits read it): always set here, from the connection, or with
 *   TRUST_PROXY from X-Forwarded-For. Whatever the client sent under that name is dropped.
 *
 * @param {http.IncomingMessage} req @param {{ trustProxy: number }} cfg @returns {Request | null} null = malformed
 */
export function toRequest(req, cfg) {
  const hops = cfg.trustProxy;
  const proto = forwarded(req, 'x-forwarded-proto', hops).toLowerCase() === 'https' ? 'https' : 'http';
  const host = forwarded(req, 'x-forwarded-host', hops) || req.headers.host || '';
  if (!HOST.test(host) || !req.url || !req.url.startsWith('/')) return null;

  let ip = forwarded(req, 'x-forwarded-for', hops).replace(/^\[|\]$/g, '');
  if (!isIP(ip)) ip = req.socket.remoteAddress || '';

  try {
    const headers = new Headers();
    for (let i = 0; i < req.rawHeaders.length; i += 2) headers.append(req.rawHeaders[i], req.rawHeaders[i + 1]);
    headers.set('CF-Connecting-IP', ip);
    // Joined as text: a path starting with «//» must stay a path and never become the host.
    const url = new URL(`${proto}://${host}${req.url}`);
    if (url.host !== host.toLowerCase().replace(proto === 'https' ? /:443$/ : /:80$/, '')) return null;
    // Only the API reads a body.
    const body = req.method !== 'GET' && req.method !== 'HEAD' && /^\/api(\/|$)/.test(url.pathname);
    return new Request(url, {
      method: req.method,
      headers,
      ...(body ? { body: /** @type {any} */ (Readable.toWeb(req)), duplex: 'half' } : {}),
    });
  } catch {
    return null;
  }
}

/** @param {http.ServerResponse} res @param {Response} response @param {boolean} head */
async function send(res, response, head) {
  const body = head || !response.body ? null : Buffer.from(await response.arrayBuffer());
  for (const [name, value] of response.headers) if (name !== 'set-cookie') res.setHeader(name, value);
  const cookies = response.headers.getSetCookie();
  if (cookies.length) res.setHeader('Set-Cookie', cookies);
  if (body) res.setHeader('Content-Length', body.length);
  res.writeHead(response.status);
  res.end(body ?? undefined);
}

/**
 * Open the database (migrations applied), load public/ and build the Worker's `env`.
 * @param {ReturnType<typeof import('./config.js').readConfig>} cfg
 */
export function createApp(cfg) {
  try {
    mkdirSync(cfg.dataDir, { recursive: true });
  } catch (e) {
    throw new ConfigError(`Cannot create the data folder ${cfg.dataDir}: ${/** @type {any} */ (e).message}`);
  }
  /** @type {import('./d1.js').Database} */
  let db;
  try {
    db = openDatabase(cfg.dbFile);
  } catch (e) {
    throw new ConfigError(
      `Cannot open the database ${cfg.dbFile}: ${/** @type {any} */ (e).message}\n` +
        'The data folder must be writable for the user the server runs as (in the container: uid 1000).',
    );
  }
  /** @type {string[]} */
  let migrated;
  try {
    migrated = applyMigrations(db, cfg.migrationsDir);
    checkPepper(db, cfg.pepper);
  } catch (e) {
    db.close();
    throw e;
  }
  const assets = loadAssets(cfg.publicDir);

  /** What the Worker sees as `env` (wrangler.jsonc: bindings, vars, secrets). */
  const env = {
    DB: db,
    ASSETS: { fetch: assets.fetch },
    PEPPER: cfg.pepper,
    ...(cfg.statsToken ? { STATS_TOKEN: cfg.statsToken } : {}),
    ...(cfg.backupToken ? { BACKUP_TOKEN: cfg.backupToken } : {}),
    ...cfg.vars,
  };

  /**
   * wrangler.jsonc «run_worker_first: /api/*»: the API always goes to the Worker; everything else is
   * a static file if there is one, and only otherwise the Worker's (its 404 and 405).
   * @param {Request} request
   */
  async function route(request) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api' || pathname.startsWith('/api/')) return worker.fetch(request, env);
    return assets.respond(request) ?? worker.fetch(request, env);
  }

  let hinted = false;
  /** The http request listener. @param {http.IncomingMessage} req @param {http.ServerResponse} res */
  async function handle(req, res) {
    if (!cfg.trustProxy && !hinted && (req.headers['x-forwarded-proto'] || req.headers['x-forwarded-for'])) {
      hinted = true;
      console.warn(
        '[server] a request carries X-Forwarded-* headers, but TRUST_PROXY is not set: they are ignored, and the ' +
          'API refuses plain http. If that was your own reverse proxy, set TRUST_PROXY=1.',
      );
    }
    try {
      const request = toRequest(req, cfg);
      const response = request ? await route(request) : withSecurityHeaders(new Response('Bad Request', { status: 400 }));
      await send(res, response, req.method === 'HEAD');
    } catch (e) {
      console.error('[server] error:', e && /** @type {any} */ (e).message ? /** @type {any} */ (e).message : 'unknown');
      if (res.headersSent) res.destroy();
      else await send(res, withSecurityHeaders(new Response('Internal Server Error', { status: 500 })), false).catch(() => res.destroy());
    }
  }

  /** Run the Worker's `scheduled` handler (the daily retention) and wait for it. @param {number} [now] */
  async function runScheduled(now = Date.now()) {
    /** @type {Promise<unknown>[]} */
    const pending = [];
    const ctx = { waitUntil: (/** @type {Promise<unknown>} */ p) => void pending.push(Promise.resolve(p)), passThroughOnException() {} };
    await worker.scheduled(/** @type {any} */ ({ scheduledTime: now, cron: RETENTION_CRON, noRetry() {} }), env, /** @type {any} */ (ctx));
    await Promise.all(pending);
  }

  return { env, db, assets, migrated, handle, runScheduled, close: () => db.close() };
}

/**
 * Call `run` every day at the cron's time. Returns a function that stops it.
 * @param {(now: number) => Promise<void>} run
 */
export function scheduleDaily(run) {
  /** @type {NodeJS.Timeout} */
  let timer;
  const arm = () => {
    timer = setTimeout(async () => {
      try {
        await run(Date.now());
      } catch (e) {
        console.error('[retention] failed:', e && /** @type {any} */ (e).message ? /** @type {any} */ (e).message : 'unknown');
      }
      arm();
    }, Math.max(1000, nextRun(Date.now()) - Date.now()));
  };
  arm();
  return () => clearTimeout(timer);
}

/**
 * @param {ReturnType<typeof createApp>} app @param {{ port: number, host: string }} o
 * @returns {Promise<http.Server>}
 */
export function listen(app, { port, host }) {
  const server = http.createServer(app.handle);
  // A request has to arrive within these (the API reads at most 8 kB); idle connections of a reverse
  // proxy are kept longer than the proxy keeps them.
  server.headersTimeout = 15_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 75_000;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}
