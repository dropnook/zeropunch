// A consistent copy of the database while the server keeps running:
//   node server/backup.js [target file]        (default: <DATA_DIR>/backup.db, replaced if it exists)
// The copy is a complete SQLite database. It is only useful together with PEPPER.

import { DatabaseSync } from 'node:sqlite';
import { rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ROOT } from './config.js';

const dataDir = (process.env.DATA_DIR ?? '').trim() || join(ROOT, 'data');
const source = join(dataDir, 'zeropunch.db');
const target = resolve(process.argv[2] || join(dataDir, 'backup.db'));

try {
  statSync(source);
  if (target === resolve(source)) throw new Error('the target is the database itself');
  rmSync(target, { force: true });
  const db = new DatabaseSync(source, { readOnly: true });
  db.exec('PRAGMA busy_timeout = 10000');
  db.prepare('VACUUM INTO ?').run(target);
  db.close();
  console.log(`[backup] ${source} → ${target} (${statSync(target).size} bytes)`);
} catch (e) {
  console.error(`[backup] failed: ${/** @type {any} */ (e).message}`);
  process.exit(1);
}
