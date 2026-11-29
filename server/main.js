// Entry point of the self-hosted server: `node server/main.js` (in the container: the CMD).

import { ConfigError, readConfig } from './config.js';
import { RETENTION_CRON, createApp, listen, nextRun, scheduleDaily } from './app.js';

/** @param {unknown} e */
function fail(e) {
  if (e instanceof ConfigError) console.error(`\n[zeropunch] ${e.message}\n`);
  else console.error('[zeropunch] cannot start:', e);
  process.exit(1);
}

try {
  const cfg = readConfig();
  const app = createApp(cfg);
  const server = await listen(app, cfg);
  const stopDaily = scheduleDaily(app.runScheduled);

  if (app.migrated.length) console.log(`[zeropunch] database migrations applied: ${app.migrated.join(', ')}`);
  console.log(`[zeropunch] database: ${cfg.dbFile}`);
  console.log(
    cfg.trustProxy
      ? `[zeropunch] TRUST_PROXY=${cfg.trustProxy}: scheme and client address are taken from the reverse proxy (X-Forwarded-Proto, X-Forwarded-For)`
      : '[zeropunch] TRUST_PROXY is off: the API answers on http://localhost only. Behind your TLS reverse proxy set TRUST_PROXY=1',
  );
  console.log(`[zeropunch] daily retention at ${new Date(nextRun(Date.now())).toISOString().slice(11, 16)} UTC (cron ${RETENTION_CRON})`);
  console.log(`[zeropunch] listening on http://${cfg.host}:${/** @type {any} */ (server.address()).port}`);

  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    stopDaily();
    server.close(() => {
      app.close();
      process.exit(0);
    });
    server.closeIdleConnections();
    setTimeout(() => server.closeAllConnections(), 5000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
} catch (e) {
  fail(e);
}
