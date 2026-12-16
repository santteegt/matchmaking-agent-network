import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, runImmediate, runRead, type Db } from './transaction.js';

let dir: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mm-tx-'));
  db = openDatabase(join(dir, 'tx.db'));
  db.run(sql`CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT NOT NULL)`);
});

afterEach(() => {
  db.$client.close();
  rmSync(dir, { recursive: true, force: true });
});

const rows = () => db.all<{ id: number; v: string }>(sql`SELECT id, v FROM t ORDER BY id`);

describe('openDatabase', () => {
  it('turns on WAL, foreign keys, a 5 s busy timeout and synchronous NORMAL', () => {
    const pragma = (name: string) => db.$client.pragma(name, { simple: true });
    expect(pragma('journal_mode')).toBe('wal');
    expect(pragma('foreign_keys')).toBe(1);
    expect(pragma('busy_timeout')).toBe(5000);
    expect(pragma('synchronous')).toBe(1); // NORMAL
  });
});

describe('runImmediate', () => {
  it('commits what the function wrote and returns its value', () => {
    const out = runImmediate(db, (tx) => {
      tx.run(sql`INSERT INTO t (v) VALUES ('a')`);
      return 42;
    });
    expect(out).toBe(42);
    expect(rows()).toEqual([{ id: 1, v: 'a' }]);
  });

  it('rolls everything back when the function throws', () => {
    expect(() =>
      runImmediate(db, (tx) => {
        tx.run(sql`INSERT INTO t (v) VALUES ('a')`);
        tx.run(sql`INSERT INTO t (v) VALUES ('b')`);
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(rows()).toEqual([]);
  });

  it('rolls back when a statement fails part-way', () => {
    expect(() =>
      runImmediate(db, (tx) => {
        tx.run(sql`INSERT INTO t (v) VALUES ('a')`);
        tx.run(sql`INSERT INTO t (v) VALUES (NULL)`);
      }),
    ).toThrow(); // Drizzle wraps the SQLite error; the NOT NULL text is on `cause`.
    expect(rows()).toEqual([]);
  });

  it('takes the write lock up front (BEGIN IMMEDIATE)', () => {
    const other = openDatabase(join(dir, 'tx.db'));
    other.$client.pragma('busy_timeout = 0');
    try {
      runImmediate(db, () => {
        // A second connection cannot start its own write transaction while this one is open.
        expect(() => runImmediate(other, () => undefined)).toThrow(/locked|busy/i);
      });
    } finally {
      other.$client.close();
    }
  });

  it('refuses an async function and leaves nothing behind', () => {
    expect(() =>
      runImmediate(db, async (tx) => {
        tx.run(sql`INSERT INTO t (v) VALUES ('a')`);
      }),
    ).toThrow(/synchronous/);
    expect(rows()).toEqual([]);
  });

  it('is usable again after a rollback', () => {
    expect(() =>
      runImmediate(db, () => {
        throw new Error('first');
      }),
    ).toThrow('first');
    runImmediate(db, (tx) => tx.run(sql`INSERT INTO t (v) VALUES ('ok')`));
    expect(rows()).toEqual([{ id: 1, v: 'ok' }]);
  });
});

describe('runRead', () => {
  it('returns the function value', () => {
    runImmediate(db, (tx) => tx.run(sql`INSERT INTO t (v) VALUES ('a')`));
    expect(runRead(db, (tx) => tx.all<{ v: string }>(sql`SELECT v FROM t`))).toEqual([{ v: 'a' }]);
  });

  it('sees one consistent snapshot while another connection commits', () => {
    runImmediate(db, (tx) => tx.run(sql`INSERT INTO t (v) VALUES ('a')`));
    const writer = openDatabase(join(dir, 'tx.db'));
    try {
      const seen = runRead(db, (tx) => {
        const first = tx.all<{ v: string }>(sql`SELECT v FROM t`).length;
        runImmediate(writer, (w) => w.run(sql`INSERT INTO t (v) VALUES ('b')`));
        const second = tx.all<{ v: string }>(sql`SELECT v FROM t`).length;
        return [first, second];
      });
      expect(seen).toEqual([1, 1]);
      expect(rows()).toHaveLength(2);
    } finally {
      writer.$client.close();
    }
  });
});
