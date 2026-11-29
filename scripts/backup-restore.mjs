// Restore a backup pulled by scripts/backup-pull.sh (see README «Backup»):
//   node scripts/backup-restore.mjs <zeropunch-….ndjson.gz> --sqlite <out.db>   fresh database for the Docker server
//                                                                               (also inside the image: README «Backup»)
//   node scripts/backup-restore.mjs <zeropunch-….ndjson.gz> --sql <out.sql>     INSERTs for an empty, migrated database
//                                                                               (npx wrangler d1 execute <db> --remote --file out.sql)
// No dependencies (node:sqlite, node:zlib). Never writes into an existing non-empty target.
//
// Both ways go through a fresh SQLite database: migrations/ are applied the way server/ applies them,
// up to the schema the backup was taken from; the rows go in; the remaining migrations follow (so an
// older backup comes out in today's schema). --sql then writes that database's rows as INSERTs.
//
// A backup is not one snapshot: the records were read after the accounts. So, before anything is
// written out, each account's counters are made consistent with its records:
// - users.seq (the account's running write number; devices pull the records `since` the seq they
//   have seen) is never lowered: raised to the highest seq of its records, then by SEQ_GAP (see there).
// - users.nrec (the number of the account's records, checked against MAX_RECORDS on every write) is
//   set to the number of its restored records: it is a count, not a running number.
// - records whose account is not in the backup (made after the accounts were read) are dropped.

import { createReadStream, closeSync, existsSync, openSync, readSync, readdirSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyMigrations, openDatabase } from '../server/d1.js';

const MIGRATIONS = fileURLToPath(new URL('../migrations/', import.meta.url));

/**
 * Added to every account's seq. Devices remember the seq they have pulled up to; after restoring an
 * older backup that number can be higher than the restored one, and the next writes would get seq
 * numbers those devices believe they already have (they would never see them). The gap puts every new
 * write above anything a device can know: more writes than an account can make in years at the daily
 * write limit. Harmless otherwise: a seq is only ever compared, never counted.
 */
export const SEQ_GAP = 1_000_000;

/** The backup file format this script reads (the header line's `zeropunch_backup`). */
export const FORMAT = 1;

const TABLES = /** @type {const} */ (['users', 'records']);
const COLUMN = /^[a-z_][a-z0-9_]{0,63}$/;

/** A problem with the input or the target: printed without a stack trace. */
export class RestoreError extends Error {}

/** The lines of a backup file (gzip, or plain NDJSON). @param {string} file */
function lines(file) {
  const fd = openSync(file, 'r');
  const magic = Buffer.alloc(2);
  const n = readSync(fd, magic, 0, 2, 0);
  closeSync(fd);
  const raw = createReadStream(file);
  const gz = n === 2 && magic[0] === 0x1f && magic[1] === 0x8b;
  const input = gz ? raw.pipe(createGunzip()) : raw;
  if (gz) raw.on('error', (e) => input.destroy(e));
  return createInterface({ input, crlfDelay: Infinity });
}

/** @param {string} path */
function refuseNonEmpty(path) {
  if (!existsSync(path)) return;
  const st = statSync(path);
  if (!st.isFile() || st.size > 0) throw new RestoreError(`${path} exists and is not empty: refusing to write into it`);
}

/** @param {unknown} v */
const sqlValue = (v) => {
  if (v === null) return 'NULL';
  if (typeof v === 'number' || typeof v === 'bigint') return String(v);
  return `'${String(v).replaceAll("'", "''")}'`;
};

/**
 * @param {string} file the backup
 * @param {{ sqlite?: string, sql?: string }} target exactly one of them
 */
export async function restore(file, target) {
  const out = resolve(/** @type {string} */ (target.sqlite ?? target.sql));
  if (!!target.sqlite === !!target.sql) throw new RestoreError('give exactly one target: --sqlite <out.db> or --sql <out.sql>');
  if (!existsSync(file)) throw new RestoreError(`${file} does not exist`);
  refuseNonEmpty(out);
  const migrations = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  // Built next to the target and renamed at the end: a failed restore leaves nothing half-written.
  const tmp = join(dirname(out), `.${basename(out)}.restore-${process.pid}`);
  const tmpDb = target.sqlite ? tmp : `${tmp}.db`;
  rmSync(tmpDb, { force: true });
  const db = openDatabase(tmpDb);
  try {
    /** @type {any} */
    let header = null;
    /** @type {Record<string, number>} */
    const seen = { users: 0, records: 0 };
    /** @type {Map<string, import('node:sqlite').StatementSync>} */
    const inserts = new Map();
    let lineNo = 0;
    for await (const line of lines(file)) {
      lineNo++;
      if (!line) continue;
      /** @type {any} */
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        throw new RestoreError(`line ${lineNo} is not JSON: the file is damaged`);
      }
      if (!header) {
        header = o;
        if (header?.zeropunch_backup !== FORMAT) throw new RestoreError(`${file} is not a Zeropunch backup (format ${FORMAT})`);
        for (const t of TABLES) if (!Number.isInteger(header[t]) || header[t] < 0) throw new RestoreError(`the header line has no row count for ${t}`);
        const schema = String(header.schema ?? '');
        if (!migrations.includes(schema)) {
          throw new RestoreError(
            schema
              ? `the backup has the schema ${schema}, which this copy of the code does not know: restore it with the newer code it came from`
              : 'the backup does not say its schema: cannot restore it safely',
          );
        }
        applyMigrations(db, MIGRATIONS, schema);
        db.raw.exec('BEGIN');
        continue;
      }
      const t = o?.t;
      const r = o?.r;
      if (!TABLES.includes(t) || !r || typeof r !== 'object' || Array.isArray(r)) throw new RestoreError(`line ${lineNo} is not a row of users or records`);
      const cols = Object.keys(r);
      if (!cols.length || !cols.every((c) => COLUMN.test(c))) throw new RestoreError(`line ${lineNo} has unexpected column names`);
      const values = cols.map((c) => r[c]);
      if (!values.every((v) => v === null || typeof v === 'string' || Number.isFinite(v))) throw new RestoreError(`line ${lineNo} has unexpected values`);
      const key = `${t}|${cols.join(',')}`;
      let st = inserts.get(key);
      if (!st) {
        st = db.raw.prepare(`INSERT INTO ${t} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`);
        inserts.set(key, st);
      }
      try {
        st.run(...values);
      } catch (e) {
        throw new RestoreError(`line ${lineNo} cannot be inserted into ${t}: ${/** @type {any} */ (e).message}`);
      }
      seen[t]++;
    }
    if (!header) throw new RestoreError(`${file} is empty`);
    for (const t of TABLES) {
      if (seen[t] !== header[t]) throw new RestoreError(`the file has ${seen[t]} rows of ${t}, its header says ${header[t]}: it is incomplete`);
    }
    db.raw.exec('COMMIT');
    applyMigrations(db, MIGRATIONS);

    // The counters (see the top of this file), in today's schema.
    const raw = db.raw;
    const one = (/** @type {string} */ sql) => Number(/** @type {any} */ (raw.prepare(sql).get())?.n ?? 0);
    raw.exec('BEGIN');
    const dropped = one('SELECT COUNT(*) AS n FROM records WHERE user_id NOT IN (SELECT id FROM users)');
    raw.exec('DELETE FROM records WHERE user_id NOT IN (SELECT id FROM users)');
    const seqRaised = one('SELECT COUNT(*) AS n FROM users WHERE seq < (SELECT MAX(seq) FROM records WHERE user_id = users.id)');
    const nrecFixed = one('SELECT COUNT(*) AS n FROM users WHERE nrec <> (SELECT COUNT(*) FROM records WHERE user_id = users.id)');
    raw
      .prepare(
        'UPDATE users SET seq = MAX(seq, COALESCE((SELECT MAX(seq) FROM records WHERE user_id = users.id), 0)) + ?, ' +
          'nrec = (SELECT COUNT(*) FROM records WHERE user_id = users.id)',
      )
      .run(SEQ_GAP);
    raw.exec('COMMIT');
    const users = one('SELECT COUNT(*) AS n FROM users');
    const records = one('SELECT COUNT(*) AS n FROM records');

    if (target.sql) {
      // One INSERT per row (no BEGIN/COMMIT: the remote database does not take them in a file).
      const fd = openSync(tmp, 'w', 0o600);
      try {
        const newest = migrations[migrations.length - 1];
        writeSync(
          fd,
          `-- Zeropunch backup of ${String(header.url ?? '')} at ${String(header.time ?? '')} (server ${String(header.version ?? '')}).\n` +
            `-- For an empty database with all migrations applied (newest: ${newest}).\n`,
        );
        for (const [t, order] of [['users', 'id'], ['records', 'user_id, id']]) {
          let buf = '';
          for (const row of raw.prepare(`SELECT * FROM ${t} ORDER BY ${order}`).iterate()) {
            const cols = Object.keys(/** @type {object} */ (row));
            buf += `INSERT INTO ${t} (${cols.join(', ')}) VALUES (${cols.map((c) => sqlValue(/** @type {any} */ (row)[c])).join(', ')});\n`;
            if (buf.length > 1 << 20) {
              writeSync(fd, buf);
              buf = '';
            }
          }
          writeSync(fd, buf);
        }
      } finally {
        closeSync(fd);
      }
    }
    db.close();
    if (target.sql) rmSync(tmpDb, { force: true });
    renameSync(tmp, out);
    return { out, header, users, records, dropped, seqRaised, nrecFixed };
  } catch (e) {
    try {
      db.close();
    } catch {}
    rmSync(tmpDb, { force: true });
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** @param {string[]} argv */
async function main(argv) {
  /** @type {{ sqlite?: string, sql?: string }} */
  const target = {};
  /** @type {string[]} */
  const files = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--sqlite' || a === '--sql') {
      if (!argv[i + 1]) throw new RestoreError(`${a} needs a file name`);
      target[a === '--sqlite' ? 'sqlite' : 'sql'] = argv[++i];
    } else if (a === '-h' || a === '--help') {
      console.log('usage: node scripts/backup-restore.mjs <backup.ndjson.gz> (--sqlite <out.db> | --sql <out.sql>)');
      return;
    } else if (a.startsWith('-')) throw new RestoreError(`unknown option ${a}`);
    else files.push(a);
  }
  if (files.length !== 1) throw new RestoreError('give one backup file (see --help)');
  const r = await restore(files[0], target);
  const h = r.header;
  console.log(`[restore] backup of ${h.url} taken ${h.time}, server ${h.version}, schema ${h.schema}`);
  console.log(`[restore] accounts: ${r.users}, records: ${r.records}`);
  console.log(`[restore] records dropped (their account is not in the backup): ${r.dropped}`);
  console.log(`[restore] accounts whose seq was raised to their records: ${r.seqRaised}; every seq moved up by ${SEQ_GAP}`);
  console.log(`[restore] accounts whose record count was corrected: ${r.nrecFixed}`);
  console.log(`[restore] written: ${r.out}`);
  if (target.sqlite) console.log('[restore] it must be zeropunch.db in the data folder (server stopped); start with the same PEPPER.');
  else console.log('[restore] run it on an empty, migrated database: npx wrangler d1 execute <database> --remote --file <that file>');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`[restore] failed: ${e instanceof RestoreError ? e.message : (e?.stack ?? e)}`);
    process.exit(1);
  });
}
