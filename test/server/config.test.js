// Settings of the self-hosted server and the files that ship with it (Dockerfile, compose, .env.example).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { readConfig, ConfigError, PEPPER_MIN } from '../../server/config.js';
import { RETENTION_CRON, nextRun } from '../../server/app.js';
import { limits } from '../../src/limits.js';
import { powBits } from '../../src/pow.js';

const read = (/** @type {string} */ p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const PEPPER = 'p'.repeat(PEPPER_MIN);

describe('readConfig', () => {
  it('refuses to start without a PEPPER of at least 32 characters, and says what to do', () => {
    for (const e of [{}, { PEPPER: '' }]) {
      expect(() => readConfig(e)).toThrow(ConfigError);
      expect(() => readConfig(e)).toThrow(/PEPPER is not set[\s\S]*openssl rand -base64 48[\s\S]*never change it/);
    }
    expect(() => readConfig({ PEPPER: 'p'.repeat(PEPPER_MIN - 1) })).toThrow(/PEPPER is too short \(31 characters, at least 32\)/);
    expect(readConfig({ PEPPER }).pepper).toBe(PEPPER);
  });

  it('defaults: port 8080, no trusted proxy, no token, the limits left to src/', () => {
    const c = readConfig({ PEPPER });
    expect(c).toMatchObject({ port: 8080, host: '0.0.0.0', trustProxy: 0, statsToken: '', vars: {} });
    expect(c.dbFile.endsWith('/data/zeropunch.db')).toBe(true);
    expect(readConfig({ PEPPER, DATA_DIR: '/data' }).dbFile).toBe('/data/zeropunch.db');
    // unset limits = the defaults of src/, which are the numbers in wrangler.jsonc
    const w = read('wrangler.jsonc');
    const L = limits(c.vars);
    const inWrangler = (/** @type {string} */ name) => Number(new RegExp(`"${name}": "(\\d+)"`).exec(w)?.[1]);
    expect(powBits(c.vars)).toBe(inWrangler('POW_BITS'));
    expect(L.regPerIp.max).toBe(inWrangler('REG_PER_IP_DAY'));
    expect(L.regGlobal.max).toBe(inWrangler('REG_GLOBAL_DAY'));
    expect(L.regGlobalMax.max).toBe(inWrangler('REG_GLOBAL_MAX_DAY'));
  });

  it('limits and token from the environment, checked', () => {
    const c = readConfig({ PEPPER, POW_BITS: '20', REG_PER_IP_DAY: ' 5 ', REG_GLOBAL_DAY: '', STATS_TOKEN: 'tok' });
    expect(c.vars).toEqual({ POW_BITS: '20', REG_PER_IP_DAY: '5' });
    expect(c.statsToken).toBe('tok');
    expect(() => readConfig({ PEPPER, POW_BITS: '33' })).toThrow(/POW_BITS must be a whole number from 0 to 32/);
    expect(() => readConfig({ PEPPER, REG_GLOBAL_DAY: '-1' })).toThrow(ConfigError);
    expect(() => readConfig({ PEPPER, REG_GLOBAL_MAX_DAY: 'many' })).toThrow(ConfigError);
    expect(() => readConfig({ PEPPER, STATS_TOKEN: 'with space' })).toThrow(/STATS_TOKEN/);
    expect(() => readConfig({ PEPPER, PORT: 'http' })).toThrow(/PORT/);
  });

  it('TRUST_PROXY: off unless switched on, a number = that many proxies', () => {
    for (const v of [undefined, '', '0', 'false', 'off', 'no']) expect(readConfig({ PEPPER, TRUST_PROXY: v }).trustProxy, String(v)).toBe(0);
    for (const v of ['1', 'true', 'on', 'yes', ' 1 ', 'TRUE']) expect(readConfig({ PEPPER, TRUST_PROXY: v }).trustProxy, v).toBe(1);
    expect(readConfig({ PEPPER, TRUST_PROXY: '2' }).trustProxy).toBe(2);
    for (const v of ['-1', '10', 'all', '*', '1.5']) expect(() => readConfig({ PEPPER, TRUST_PROXY: v }), v).toThrow(ConfigError);
  });
});

describe('the daily run', () => {
  it('is due at the time of the Cron Trigger in wrangler.jsonc (UTC)', () => {
    expect(read('wrangler.jsonc')).toContain(`"crons": ["${RETENTION_CRON}"]`);
    expect(RETENTION_CRON).toMatch(/^\d{1,2} \d{1,2} \* \* \*$/);
    const at = (/** @type {string} */ iso) => new Date(nextRun(Date.parse(iso))).toISOString();
    expect(at('2026-11-29T00:00:00Z')).toBe('2026-11-29T03:17:00.000Z');
    expect(at('2026-11-29T03:16:59Z')).toBe('2026-11-29T03:17:00.000Z');
    expect(at('2026-11-29T03:17:00Z')).toBe('2026-11-30T03:17:00.000Z');
    expect(at('2026-12-31T23:59:00Z')).toBe('2027-01-01T03:17:00.000Z');
  });
});

describe('files that ship', () => {
  it('.env.example: an empty PEPPER (the server refuses it), how to make one, proxy trust off', () => {
    const e = read('.env.example');
    expect(e).toMatch(/^PEPPER=$/m);
    expect(e).toContain('openssl rand -base64 48');
    expect(e).toMatch(/NEVER change it/);
    expect(e).toMatch(/^TRUST_PROXY=0$/m);
    // every variable the server reads is named there
    for (const name of ['STATS_TOKEN', 'POW_BITS', 'REG_PER_IP_DAY', 'REG_GLOBAL_DAY', 'REG_GLOBAL_MAX_DAY', 'LISTEN']) expect(e, name).toMatch(new RegExp(`^#?${name}=`, 'm'));
    expect(() => readConfig(Object.fromEntries([...e.matchAll(/^([A-Z_]+)=(.*)$/gm)].map((m) => [m[1], m[2]])))).toThrow(/PEPPER is not set/);
  });

  it('Dockerfile: unprivileged user, health check, the folders the server needs', () => {
    const d = read('Dockerfile');
    expect(d).toMatch(/^USER node$/m);
    expect(d).toMatch(/^HEALTHCHECK .*server\/healthcheck\.js/m);
    expect(d).toMatch(/^CMD \["node", "server\/main\.js"\]$/m);
    expect(d).toMatch(/^VOLUME \/data$/m);
    for (const dir of ['migrations', 'public', 'src', 'server']) {
      expect(d, dir).toMatch(new RegExp(`^COPY ${dir} \\./${dir}$`, 'm'));
      expect(read('.dockerignore'), dir).toMatch(new RegExp(`^!${dir}$`, 'm'));
    }
    // the restore of a pulled backup runs inside the image (README «Backup»)
    expect(d).toMatch(/^COPY scripts\/backup-restore\.mjs \.\/scripts\/backup-restore\.mjs$/m);
    expect(read('.dockerignore')).toMatch(/^!scripts\/backup-restore\.mjs$/m);
    for (const m of read('scripts/backup-restore.mjs').matchAll(/^import .* from '([^']+)';$/gm)) expect(m[1]).toMatch(/^(node:|\.\.\/server\/)/);
    // no dependency is installed: the server imports nothing outside Node and this repository
    expect(d).not.toMatch(/npm (ci|install)/);
    for (const f of ['app.js', 'assets.js', 'backup.js', 'config.js', 'd1.js', 'healthcheck.js', 'main.js']) {
      for (const m of read(`server/${f}`).matchAll(/^import .* from '([^']+)';$/gm)) expect(m[1], `${f}: ${m[1]}`).toMatch(/^(node:|\.\.?\/)/);
    }
  });

  it('compose.yaml: named volume for the database, local port only, PEPPER required', () => {
    const c = read('compose.yaml');
    expect(c).toMatch(/- zeropunch-data:\/data/);
    expect(c).toMatch(/^volumes:\n(?:\s*#.*\n)*\s+zeropunch-data:/m);
    expect(c).toContain('"${LISTEN:-127.0.0.1:8080}:8080"');
    expect(c).toMatch(/PEPPER: \$\{PEPPER:\?/);
    expect(c).toMatch(/env_file: \.env/);
    expect(c).not.toMatch(/PEPPER: [A-Za-z0-9+/=]{16,}/);
  });
});
