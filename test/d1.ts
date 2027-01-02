import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';

/** D1 refuses a SELECT with more parts than this, joined by UNION ALL or the like. SQLite itself allows 500. */
const MOST_PARTS = 5;

/** The small part of D1 that the checker uses, on the SQLite that comes with Node. */
export function database(): D1Database {
  const sqlite = new DatabaseSync(':memory:', { limits: { compoundSelect: MOST_PARTS } });
  sqlite.exec(readFileSync(join(import.meta.dirname, '../schema.sql'), 'utf8'));

  const statement = (prepared: StatementSync, values: SQLInputValue[] = []) => ({
    bind: (...next: SQLInputValue[]) => statement(prepared, next),
    run: () => ({ results: prepared.all(...values) }),
    all: async () => ({ results: prepared.all(...values) }),
  });
  return {
    prepare: (sql: string) => statement(sqlite.prepare(sql)),
    // All or nothing, like D1.
    batch: async (statements: { run(): unknown }[]) => {
      sqlite.exec('BEGIN');
      try {
        const answers = statements.map((each) => each.run());
        sqlite.exec('COMMIT');
        return answers;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  } as unknown as D1Database;
}

/**
 * What goes wrong with one request:
 * - `fails`: nothing is done, and the answer is an error.
 * - `lost`: it is done, but the answer is an error all the same.
 * - `cut`: it is done, but only a part of the answer arrives.
 * - a number: the answer takes this many milliseconds. With Infinity none ever comes, and nothing is done.
 */
export type Trouble = 'fails' | 'lost' | 'cut' | number;

/**
 * The same database with trouble. `trouble` is asked once for each request, with its statements: the SQL of
 * each and the values after it. The requests that were made are in `requests`.
 */
export function troubled(db: D1Database, trouble: (statements: string[]) => Trouble | undefined = () => undefined) {
  interface Statement { text: string; real: D1PreparedStatement }
  interface Answer { results?: unknown[] }
  const requests: string[][] = [];

  async function request(statements: Statement[], run: () => Promise<Answer[]>): Promise<Answer[]> {
    const texts = statements.map(({ text }) => text);
    requests.push(texts);
    const what = trouble(texts);
    if (what === 'fails') throw new Error('D1_ERROR');
    if (what === Infinity) return new Promise(() => undefined);
    if (typeof what === 'number') await new Promise((resolve) => setTimeout(resolve, what));
    const answers = await run();
    if (what === 'lost') throw new Error('D1_ERROR: Network connection lost.');
    if (what !== 'cut') return answers;
    return answers.length > 1 ? answers.slice(0, -1) : [{}];
  }

  const statement = (sql: string, values: unknown[] = []) => {
    const real = db.prepare(sql).bind(...values);
    const one = { text: [sql, ...values].join(' '), real };
    const all = async () => (await request([one], async () => [await real.all()]))[0];
    return { ...one, bind: (...next: unknown[]) => statement(sql, next), run: all, all };
  };
  return {
    requests,
    db: {
      prepare: (sql: string) => statement(sql),
      batch: (statements: Statement[]) => request(statements, () => db.batch(statements.map(({ real }) => real))),
    } as unknown as D1Database,
  };
}
