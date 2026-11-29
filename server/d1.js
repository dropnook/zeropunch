// The part of the D1 API that src/ uses, on a SQLite file (Node's built-in node:sqlite, no native
// build): prepare → bind → first / all / run, batch (one transaction) and exec. Results have the D1
// shapes: { results, success, meta: { changes, last_row_id, … } }; first() gives a row, a column or null.
//
// node:sqlite is synchronous and there is one connection, so every statement and every batch is atomic
// here as it is in D1 (src/limits.js relies on that).

import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Compiled statements kept per connection (the server uses a few dozen distinct ones). */
const MAX_CACHED = 256;

/** @param {unknown} v */
function bindable(v) {
  if (v === undefined) throw new TypeError("D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined'");
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  return v;
}

class Statement {
  /** @param {Database} db @param {string} sql @param {unknown[]} [params] */
  constructor(db, sql, params = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  /** @param {...unknown} values */
  bind(...values) {
    return new Statement(this.db, this.sql, values.map(bindable));
  }

  /** First row, one of its columns, or null when there is no row. @param {string} [column] */
  async first(column) {
    const row = this.db.execute(this).results[0];
    if (!row) return null;
    if (column === undefined) return row;
    if (!Object.hasOwn(row, column)) throw new Error(`D1_ERROR: Column not found (${column})`);
    return row[column];
  }

  async all() {
    return this.db.execute(this);
  }

  async run() {
    return this.db.execute(this);
  }
}

export class Database {
  /** @param {DatabaseSync} raw */
  constructor(raw) {
    this.raw = raw;
    /** @type {Map<string, import('node:sqlite').StatementSync>} */
    this.cache = new Map();
    this.totalChanges = raw.prepare('SELECT total_changes() AS n, last_insert_rowid() AS id');
    this.size = raw.prepare('SELECT page_count * page_size AS n FROM pragma_page_count(), pragma_page_size()');
  }

  /** @param {string} sql */
  prepare(sql) {
    return new Statement(this, sql);
  }

  /** @param {string} sql */
  compiled(sql) {
    let st = this.cache.get(sql);
    if (!st) {
      if (this.cache.size >= MAX_CACHED) this.cache.clear();
      st = this.raw.prepare(sql);
      this.cache.set(sql, st);
    }
    return st;
  }

  /**
   * Run one statement to its end. Rows come from all() (also for INSERT … RETURNING); the number of
   * changed rows is the difference of total_changes(), which is 0 for a SELECT.
   * @param {Statement} stmt
   */
  execute(stmt) {
    const t0 = performance.now();
    const st = this.compiled(stmt.sql);
    const before = Number(this.totalChanges.get()?.n);
    const results = st.all(.../** @type {any[]} */ (stmt.params)).map((r) => ({ ...r }));
    const after = this.totalChanges.get();
    const changes = Number(after?.n) - before;
    const size = this.size;
    return {
      results,
      success: true,
      meta: {
        duration: performance.now() - t0,
        changes,
        last_row_id: Number(after?.id),
        changed_db: changes > 0,
        /** Database size in bytes (read when asked for: only the operator statistics use it). */
        get size_after() {
          return Number(size.get()?.n);
        },
      },
    };
  }

  /** All statements in one transaction: either every one of them takes effect or none. @param {Statement[]} statements */
  async batch(statements) {
    if (!statements.length) return [];
    this.raw.exec('BEGIN IMMEDIATE');
    try {
      const out = statements.map((s) => this.execute(s));
      this.raw.exec('COMMIT');
      return out;
    } catch (e) {
      this.raw.exec('ROLLBACK');
      throw e;
    }
  }

  /** Several statements in one string, no parameters, no rows back. @param {string} sql */
  async exec(sql) {
    const t0 = performance.now();
    this.raw.exec(sql);
    return { count: sql.split(';').filter((s) => s.trim()).length, duration: performance.now() - t0 };
  }

  close() {
    this.cache.clear();
    this.raw.close();
  }
}

/**
 * Open (or create) the database file. One file at rest: rollback journal instead of WAL, so a copy
 * of the file taken while the server is stopped is the whole database, and it also works on storage
 * without shared memory (network and FUSE mounts).
 * @param {string} file path, or ':memory:'
 */
export function openDatabase(file) {
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  return new Database(raw);
}

/**
 * Apply the files of migrations/ in name order, each one once. They are tracked in `d1_migrations`,
 * the table (name and shape) that `wrangler d1 migrations apply` keeps, so a database exported from
 * D1 continues here where it stood. Each file runs in one transaction together with its entry.
 * `until` stops after that file (scripts/backup-restore.mjs loads a backup into the schema it was
 * taken from, then applies the rest).
 * @param {Database} db @param {string} dir @param {string} [until]
 * @returns {string[]} the files applied by this call
 */
export function applyMigrations(db, dir, until) {
  const raw = db.raw;
  raw.exec(
    'CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, ' +
      'applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)',
  );
  const done = new Set(raw.prepare('SELECT name FROM d1_migrations').all().map((r) => r.name));
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .filter((f) => until === undefined || f <= until);
  /** @type {string[]} */
  const applied = [];
  for (const name of files) {
    if (done.has(name)) continue;
    raw.exec('BEGIN IMMEDIATE');
    try {
      raw.exec(readFileSync(join(dir, name), 'utf8'));
      raw.prepare('INSERT INTO d1_migrations (name) VALUES (?)').run(name);
      raw.exec('COMMIT');
    } catch (e) {
      raw.exec('ROLLBACK');
      throw new Error(`migration ${name} failed: ${/** @type {any} */ (e)?.message ?? e}`);
    }
    applied.push(name);
  }
  return applied;
}
