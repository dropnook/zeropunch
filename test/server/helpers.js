// Helpers for the self-hosted server tests: a temp data folder, an app on a free port, plain HTTP calls.
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readConfig } from '../../server/config.js';
import { createApp, listen } from '../../server/app.js';

export const PEPPER = 'test-pepper-for-the-self-hosted-server-0123456789';

/** @type {string[]} */
const dirs = [];
export function tempDir() {
  const d = mkdtempSync(join(tmpdir(), 'zeropunch-test-'));
  dirs.push(d);
  return d;
}
export function removeTempDirs() {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
}

/**
 * Start the server on a free port of 127.0.0.1.
 * @param {Record<string, string>} [env] on top of PEPPER, a small proof of work and a fresh DATA_DIR
 */
export async function start(env = {}) {
  const cfg = readConfig({ PEPPER, POW_BITS: '4', DATA_DIR: tempDir(), PORT: '0', HOST: '127.0.0.1', ...env });
  const app = createApp(cfg);
  const server = await listen(app, cfg);
  const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  return {
    app,
    cfg,
    port,
    origin: `http://127.0.0.1:${port}`,
    async stop() {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      app.close();
    },
  };
}

/** Cookie jar of one «device». */
export class Jar {
  constructor() {
    /** @type {Map<string, string>} */
    this.map = new Map();
  }
  /** @param {string[]} setCookies */
  take(setCookies) {
    for (const sc of setCookies) {
      const [pair, ...attrs] = sc.split(';');
      const i = pair.indexOf('=');
      const gone = attrs.some((a) => /^\s*max-age=0$/i.test(a));
      if (gone || !pair.slice(i + 1)) this.map.delete(pair.slice(0, i).trim());
      else this.map.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
  }
  header() {
    return [...this.map].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

/**
 * One request over a real socket (node:http, so the Host header can be anything).
 * `origin` defaults to the server's own origin (what a browser sends on same-origin writes).
 * @param {{ port: number, origin: string }} s @param {string} method @param {string} path
 * @param {{ body?: any, jar?: Jar, headers?: Record<string, string>, origin?: string | null }} [o]
 * @returns {Promise<{ status: number, headers: http.IncomingHttpHeaders, text: string, json: () => any }>}
 */
export function call(s, method, path, o = {}) {
  /** @type {Record<string, string>} */
  const headers = {};
  const origin = o.origin === undefined ? s.origin : o.origin;
  if (origin && method !== 'GET' && method !== 'HEAD') headers.Origin = origin;
  const body = o.body === undefined ? null : JSON.stringify(o.body);
  if (body !== null) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = String(Buffer.byteLength(body));
  }
  if (o.jar && o.jar.map.size) headers.Cookie = o.jar.header();
  // An empty value in o.headers removes a header the helper would set.
  for (const [k, v] of Object.entries(o.headers || {})) {
    if (v === '') delete headers[k];
    else headers[k] = v;
  }
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: s.port, method, path, headers }, (res) => {
      /** @type {Buffer[]} */
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (o.jar) o.jar.take(res.headers['set-cookie'] || []);
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json: () => JSON.parse(text) });
      });
    });
    req.on('error', reject);
    req.end(body ?? undefined);
  });
}
