// Brings the database of an older copy to the newest form: npm run upgrade-db -- --remote (or --local).
// It only adds tables and columns, so no row is deleted, and it can be run again at any time.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const ROOT = join(import.meta.dirname, '..');

/** Every table of the newest form. */
const TABLES = [...readFileSync(join(ROOT, 'schema.sql'), 'utf8').matchAll(/^CREATE TABLE IF NOT EXISTS (\w+)/gm)]
  .map((match) => match[1]!);

/**
 * Columns that came after the first version, because schema.sql only creates tables that aren't there.
 * Each one has a default, so the rows from before stay and the version from before can still write.
 */
const ADDED = [
  { table: 'services', column: 'reason', type: "TEXT NOT NULL DEFAULT ''" },
  { table: 'services', column: 'ms', type: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'hours', column: 'ms', type: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'days', column: 'ms', type: 'INTEGER NOT NULL DEFAULT 0' },
];

export interface Database {
  /** Runs schema.sql, which creates the tables that are missing. */
  file(): void;
  /** Runs SQL, and gives the rows of a SELECT. */
  command(sql: string): Record<string, unknown>[];
}

/** Adds what is missing, and says which columns that were. */
export function upgrade(db: Database): string[] {
  db.file();
  const columns = db.command('SELECT m.name AS part, c.name AS name FROM sqlite_master m, pragma_table_info(m.name) c ' +
    `WHERE m.type = 'table' AND m.name IN (${TABLES.map((table) => `'${table}'`).join(', ')})`);
  const absent = TABLES.filter((table) => !columns.some(({ part }) => part === table));
  // Then schema.sql didn't run, so nothing else may change the database either.
  if (absent.length) throw new Error(`No column was added, because these tables are still missing: ${absent.join(', ')}`);
  const there = columns.map(({ part, name }) => `${part}.${name}`);
  const missing = ADDED.filter(({ table, column }) => !there.includes(`${table}.${column}`));
  if (missing.length) {
    db.command(missing.map(({ table, column, type }) => `ALTER TABLE ${table} ADD COLUMN ${column} ${type}`).join('; '));
  }
  return missing.map(({ table, column }) => `${table}.${column}`);
}

/** Only a yes counts, so no answer and Ctrl+C change nothing. */
async function agreed(question: string): Promise<boolean> {
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise<string>((done) => {
    lines.once('close', () => done(''));
    lines.question(`${question} (y/n) `, done);
  });
  lines.close();
  return /^y(es)?$/i.test(answer.trim());
}

if (import.meta.main) {
  const [where, ...rest] = process.argv.slice(2);
  if ((where !== '--local' && where !== '--remote') || rest.length) {
    console.error('Say which database: npm run upgrade-db -- --remote (at Cloudflare) or --local (on your computer)');
    process.exit(1);
  }
  // Asked here, because wrangler ends without an error after a no, and the columns would still be added.
  if (where === '--remote' &&
    !await agreed("This changes the database at Cloudflare, which doesn't answer other requests for a moment. Go on?")) {
    console.error('Nothing was changed.');
    process.exit(1);
  }
  // Started without npx, which Node.js doesn't find on Windows and which loads another version if none is installed.
  // DB is the name of the database in wrangler.jsonc that stays when your database is called something else.
  const wrangler = [join(ROOT, 'node_modules/wrangler/bin/wrangler.js'), 'd1', 'execute', 'DB', where];
  const added = upgrade({
    file: () => void execFileSync(process.execPath, [...wrangler, '--yes', '--file', 'schema.sql'],
      { cwd: ROOT, stdio: 'inherit' }),
    command: (sql) => {
      const out = execFileSync(process.execPath, [...wrangler, '--json', '--command', sql],
        { cwd: ROOT, encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'] });
      return JSON.parse(out)[0].results;
    },
  });
  console.log(added.length ? `Added ${added.join(', ')}.` : 'No column was missing.');
}
