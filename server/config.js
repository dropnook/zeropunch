// Settings of the self-hosted server, read from the process environment (see .env.example).
// The four limits have no defaults here: when one is not set, src/ uses its own default, the same
// number that wrangler.jsonc sets for the hosted Worker.

import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

/** A setting the operator has to fix: shown without a stack trace, the server does not start. */
export class ConfigError extends Error {}

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const PEPPER_MIN = 32;

const VARS = /** @type {const} */ ({ POW_BITS: 32, REG_PER_IP_DAY: 1e9, REG_GLOBAL_DAY: 1e9, REG_GLOBAL_MAX_DAY: 1e9 });

/** @param {Record<string, string | undefined>} e */
export function readConfig(e = process.env) {
  const pepper = e.PEPPER ?? '';
  if (!pepper) {
    throw new ConfigError(
      'PEPPER is not set. It is the server secret behind every account: create one with\n' +
        '  openssl rand -base64 48\n' +
        'put it into .env (PEPPER=…), keep a copy somewhere safe and never change it.',
    );
  }
  if (pepper.length < PEPPER_MIN) {
    throw new ConfigError(
      `PEPPER is too short (${pepper.length} characters, at least ${PEPPER_MIN}). Create one with\n  openssl rand -base64 48`,
    );
  }

  /** @type {Record<string, string>} */
  const vars = {};
  for (const [name, max] of Object.entries(VARS)) {
    const v = (e[name] ?? '').trim();
    if (!v) continue;
    if (!/^\d{1,10}$/.test(v) || Number(v) > max) throw new ConfigError(`${name} must be a whole number from 0 to ${max}, not "${v}".`);
    vars[name] = v;
  }

  const stats = e.STATS_TOKEN ?? '';
  if (stats && !/^[\x21-\x7e]{1,512}$/.test(stats)) {
    throw new ConfigError('STATS_TOKEN must be 1 to 512 printable ASCII characters without spaces.');
  }
  const backup = e.BACKUP_TOKEN ?? '';
  if (backup && !/^[\x21-\x7e]{1,512}$/.test(backup)) {
    throw new ConfigError('BACKUP_TOKEN must be 1 to 512 printable ASCII characters without spaces.');
  }
  if (backup && backup === stats) throw new ConfigError('BACKUP_TOKEN must not be the same as STATS_TOKEN.');

  // Number of reverse proxies in front whose X-Forwarded-* headers are believed. 0 = none.
  const tp = (e.TRUST_PROXY ?? '').trim().toLowerCase();
  let trustProxy = 0;
  if (['1', 'true', 'yes', 'on'].includes(tp)) trustProxy = 1;
  else if (/^[2-9]$/.test(tp)) trustProxy = Number(tp);
  else if (tp && !['0', 'false', 'no', 'off'].includes(tp)) {
    throw new ConfigError(`TRUST_PROXY must be 0 (no proxy), 1 (one reverse proxy in front) or the number of proxies up to 9, not "${tp}".`);
  }

  const port = Number((e.PORT ?? '').trim() || 8080);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new ConfigError(`PORT must be a port number, not "${e.PORT}".`);

  const dataDir = (e.DATA_DIR ?? '').trim() || join(ROOT, 'data');
  return {
    pepper,
    vars,
    statsToken: stats,
    backupToken: backup,
    trustProxy,
    port,
    host: (e.HOST ?? '').trim() || '0.0.0.0',
    dataDir,
    dbFile: join(dataDir, 'zeropunch.db'),
    publicDir: join(ROOT, 'public'),
    migrationsDir: join(ROOT, 'migrations'),
  };
}
