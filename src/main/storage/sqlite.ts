import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';

/**
 * The part of better-sqlite3's API Kite uses, on Node's built-in SQLite (`node:sqlite`). The same code runs in
 * Electron's main process, in a utility process and in plain Node, the brain's runtime from Phase 2 on, with no native
 * module to rebuild for each Electron version.
 *
 * Behaviour kept from better-sqlite3: BLOBs read back as Buffers (safeStorage decrypts only Buffers), `undefined`
 * binds as NULL and booleans as 0/1, `transaction(fn)` returns a function and nests as savepoints, and
 * `pragma(text, { simple: true })` returns the first column of the first row.
 */
type Params = unknown[];
type Row = Record<string, unknown>;

const value = (v: unknown): SQLInputValue => v === undefined ? null : typeof v === 'boolean' ? Number(v) : v as SQLInputValue;
const bind = (params: Params): SQLInputValue[] | [Record<string, SQLInputValue>, ...SQLInputValue[]] => {
  const [first] = params;
  if (params.length === 1 && first && typeof first === 'object' && !(first instanceof Uint8Array)) {
    const named: Record<string, SQLInputValue> = {};
    for (const [key, v] of Object.entries(first)) named[key] = value(v);
    return [named];
  }
  return params.map(value);
};
const row = <T>(raw: unknown): T => {
  if (!raw) return raw as T;
  const out: Row = {};
  for (const [key, v] of Object.entries(raw as Row)) out[key] = v instanceof Uint8Array && !Buffer.isBuffer(v) ? Buffer.from(v.buffer, v.byteOffset, v.byteLength) : v;
  return out as T;
};

export interface RunResult { changes: number; lastInsertRowid: number }

export class Statement {
  constructor(private statement: StatementSync) {}
  run(...params: Params): RunResult {
    const result = this.statement.run(...bind(params) as SQLInputValue[]);
    return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) };
  }
  get<T = unknown>(...params: Params): T | undefined { return row<T>(this.statement.get(...bind(params) as SQLInputValue[])); }
  all<T = unknown>(...params: Params): T[] { return this.statement.all(...bind(params) as SQLInputValue[]).map(r => row<T>(r)); }
}

export class Database {
  private db: DatabaseSync;
  private depth = 0;
  constructor(filename: string, options: { readonly?: boolean } = {}) {
    this.db = new DatabaseSync(filename, { readOnly: !!options.readonly });
  }
  get open() { return this.db.isOpen; }
  exec(sql: string) { this.db.exec(sql); return this; }
  prepare(sql: string) { return new Statement(this.db.prepare(sql)); }
  pragma(source: string, options: { simple?: boolean } = {}): unknown {
    const rows = this.db.prepare(`PRAGMA ${source}`).all().map(r => row<Row>(r));
    return options.simple ? (rows[0] ? Object.values(rows[0])[0] : undefined) : rows;
  }
  /** Wraps `fn` in a transaction (a savepoint when already inside one); call the result to run it. */
  transaction<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
    return (...args: A) => {
      const name = `kite_${this.depth}`;
      this.db.exec(this.depth ? `SAVEPOINT ${name}` : 'BEGIN');
      this.depth++;
      try {
        const result = fn(...args);
        this.depth--;
        this.db.exec(this.depth ? `RELEASE ${name}` : 'COMMIT');
        return result;
      } catch (error) {
        this.depth--;
        if (this.db.isTransaction) this.db.exec(this.depth ? `ROLLBACK TO ${name}; RELEASE ${name}` : 'ROLLBACK');
        throw error;
      }
    };
  }
  close() { if (this.db.isOpen) this.db.close(); }
}
