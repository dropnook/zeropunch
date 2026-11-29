// Static files from public/, served the way Workers Static Assets serves them with this project's
// wrangler.jsonc (html_handling "auto-trailing-slash", not_found_handling "none"), including
// public/_headers and public/_redirects. Compared request by request against `wrangler dev`.
//
// All files are read once at start (public/ is under a megabyte): no file-system access per request,
// so a request path can never reach a file outside public/.

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const TYPES = /** @type {Record<string, string>} */ ({
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  json: 'application/json',
  webmanifest: 'application/manifest+json',
  xml: 'application/xml',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  wasm: 'application/wasm',
  pdf: 'application/pdf',
});

/** Not served: the two control files, and what an operating system leaves behind. */
const SKIP = new Set(['/_headers', '/_redirects', '/.assetsignore']);

/** @typedef {{ body: Buffer, type: string, etag: string }} Asset */

/** @param {string} dir @param {string} prefix @param {Map<string, Asset>} out */
function walk(dir, prefix, out) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = `${prefix}/${e.name}`;
    if (e.isDirectory()) walk(join(dir, e.name), path, out);
    else if (e.isFile() && !SKIP.has(path) && e.name !== '.DS_Store') {
      const body = readFileSync(join(dir, e.name));
      const ext = e.name.includes('.') ? e.name.slice(e.name.lastIndexOf('.') + 1).toLowerCase() : '';
      out.set(path, {
        body,
        type: TYPES[ext] || 'application/octet-stream',
        etag: `"${createHash('sha256').update(body).digest('hex').slice(0, 32)}"`,
      });
    }
  }
}

/** A path pattern of _headers / _redirects (`*` = anything, `:name` = one segment) as a RegExp. @param {string} pattern */
function patternRegExp(pattern) {
  /** @type {string[]} */
  const names = [];
  const src = pattern.replace(/[.+?^${}()|[\]\\]|\*|:[A-Za-z]\w*/g, (m) => {
    if (m === '*') {
      names.push('splat');
      return '(.*)';
    }
    if (m.startsWith(':')) {
      names.push(m.slice(1));
      return '([^/]+)';
    }
    return `\\${m}`;
  });
  return { re: new RegExp(`^${src}$`), names };
}

/**
 * public/_headers: a path pattern on its own line, below it indented `Name: value` lines
 * (`! Name` removes a header). Every matching rule applies.
 * @param {string} text
 */
export function parseHeaders(text) {
  /** @type {{ re: RegExp, set: [string, string][], unset: string[] }[]} */
  const rules = [];
  let cur = null;
  for (const line of text.split('\n')) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      cur = { re: patternRegExp(s).re, set: /** @type {[string, string][]} */ ([]), unset: /** @type {string[]} */ ([]) };
      rules.push(cur);
    } else if (cur) {
      if (s.startsWith('!')) cur.unset.push(s.slice(1).trim());
      else if (s.includes(':')) cur.set.push([s.slice(0, s.indexOf(':')).trim(), s.slice(s.indexOf(':') + 1).trim()]);
    }
  }
  return rules;
}

/**
 * public/_redirects: `from to [status]` per line (default 302). Exact paths are looked up first, then
 * the patterns in file order. Proxying (status 200) is not supported and skipped.
 * @param {string} text
 */
export function parseRedirects(text) {
  /** @type {Map<string, { to: string, status: number }>} */
  const exact = new Map();
  /** @type {{ re: RegExp, names: string[], to: string, status: number }[]} */
  const patterns = [];
  for (const line of text.split('\n')) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const [from, to, code] = s.split(/\s+/);
    const status = code ? Number(code) : 302;
    if (!from || !to || ![301, 302, 303, 307, 308].includes(status)) continue;
    if (/[*:]/.test(from)) patterns.push({ ...patternRegExp(from), to, status });
    else if (!exact.has(from)) exact.set(from, { to, status });
  }
  return { exact, patterns };
}

/** @param {string} dir absolute path of public/ */
export function loadAssets(dir) {
  /** @type {Map<string, Asset>} */
  const files = new Map();
  walk(dir, '', files);
  const read = (/** @type {string} */ name) => {
    try {
      return readFileSync(join(dir, name), 'utf8');
    } catch {
      return '';
    }
  };
  const headerRules = parseHeaders(read('_headers'));
  const redirects = parseRedirects(read('_redirects'));

  /** @param {string} path decoded pathname @returns {{ to: string, status: number } | null} */
  function redirectFor(path) {
    const hit = redirects.exact.get(path);
    if (hit) return hit;
    for (const p of redirects.patterns) {
      const m = p.re.exec(path);
      if (!m) continue;
      let to = p.to;
      p.names.forEach((n, i) => (to = to.replaceAll(`:${n}`, m[i + 1])));
      return { to, status: p.status };
    }
    return null;
  }

  /**
   * html_handling "auto-trailing-slash": /dir/ serves /dir/index.html, /page serves /page.html, and
   * every other spelling of the two redirects to that one.
   * @param {string} path decoded pathname @returns {{ file: Asset } | { redirect: string } | null}
   */
  function resolve(path) {
    const has = (/** @type {string} */ p) => files.has(p);
    if (path.endsWith('/index.html') && has(path)) return { redirect: path.slice(0, -'index.html'.length) };
    if (path.endsWith('/index') && has(`${path}.html`)) return { redirect: path.slice(0, -'index'.length) };
    if (path.endsWith('.html') && has(path)) return { redirect: path.slice(0, -'.html'.length) };
    if (has(path)) return { file: /** @type {Asset} */ (files.get(path)) };
    if (path.endsWith('/')) {
      if (has(`${path}index.html`)) return { file: /** @type {Asset} */ (files.get(`${path}index.html`)) };
      if (path.length > 1 && has(`${path.slice(0, -1)}.html`)) return { redirect: path.slice(0, -1) };
      return null;
    }
    if (has(`${path}.html`)) return { file: /** @type {Asset} */ (files.get(`${path}.html`)) };
    if (has(`${path}/index.html`)) return { redirect: `${path}/` };
    return null;
  }

  /** The headers of public/_headers for this request path, on top of the response's own. @param {string} path @param {Response} res */
  function withRules(path, res) {
    /** @type {Set<string>} */
    const mine = new Set();
    for (const rule of headerRules) {
      if (!rule.re.test(path)) continue;
      for (const name of rule.unset) res.headers.delete(name);
      for (const [name, value] of rule.set) {
        const k = name.toLowerCase();
        // A header named by two rules is joined; a rule replaces the default of the file itself.
        if (mine.has(k)) res.headers.append(name, value);
        else res.headers.set(name, value);
        mine.add(k);
      }
    }
    return res;
  }

  /**
   * The response for a request that a redirect rule or a file answers, or null when nothing matches
   * (the caller then lets the Worker code answer, as Cloudflare does).
   * @param {Request} request @returns {Response | null}
   */
  function respond(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    /** @type {string} */
    let decoded;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      return null;
    }
    const redirect = (/** @type {number} */ status, /** @type {string} */ to) =>
      withRules(path, new Response(null, { status, headers: { Location: to } }));

    const rule = redirectFor(decoded);
    if (rule) return redirect(rule.status, rule.to.includes('?') ? rule.to : rule.to + url.search);

    // Another spelling of the same path (doubled slashes, needless %-escapes) redirects to the plain one.
    const plain = decoded.replace(/\/{2,}/g, '/');
    const canonical = encodeURI(plain);
    if (canonical !== path) return resolve(plain) ? redirect(307, canonical + url.search) : null;

    const hit = resolve(decoded);
    if (!hit) return null;
    if ('redirect' in hit) return redirect(307, encodeURI(hit.redirect) + url.search);
    if (request.method !== 'GET' && request.method !== 'HEAD') return withRules(path, new Response(null, { status: 405 }));

    const { body, type, etag } = hit.file;
    const headers = { 'Content-Type': type, ETag: etag, 'Cache-Control': 'public, max-age=0, must-revalidate' };
    const known = (request.headers.get('If-None-Match') || '').split(',').map((t) => t.trim().replace(/^W\//, ''));
    if (known.includes(etag) || known.includes('*')) return withRules(path, new Response(null, { status: 304, headers }));
    if (request.method === 'HEAD') {
      return withRules(path, new Response(null, { headers: { ...headers, 'Content-Length': String(body.length) } }));
    }
    return withRules(path, new Response(/** @type {any} */ (body), { headers }));
  }

  return {
    files,
    respond,
    /** What the Worker's `env.ASSETS.fetch()` gives: the file, or an empty 404. @param {Request} request */
    async fetch(request) {
      return respond(request) ?? new Response(null, { status: 404 });
    },
  };
}
