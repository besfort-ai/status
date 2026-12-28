import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';

/** The small part of D1 that the checker uses, on the SQLite that comes with Node. */
export function database(): D1Database {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(join(import.meta.dirname, '../schema.sql'), 'utf8'));

  const statement = (prepared: StatementSync, values: SQLInputValue[] = []) => ({
    bind: (...next: SQLInputValue[]) => statement(prepared, next),
    run: () => ({ results: prepared.all(...values) }),
    all: async () => ({ results: prepared.all(...values) }),
  });
  return {
    prepare: (sql: string) => statement(sqlite.prepare(sql)),
    batch: async (statements: { run(): unknown }[]) => statements.map((each) => each.run()),
  } as unknown as D1Database;
}
