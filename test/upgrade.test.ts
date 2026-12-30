import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { upgrade } from '../scripts/upgrade-db.ts';

const schema = readFileSync(join(import.meta.dirname, '../schema.sql'), 'utf8');

/** The tables as the first version made them. */
const FIRST = `
CREATE TABLE services (id TEXT PRIMARY KEY, checked INTEGER NOT NULL, up INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE hours (service TEXT NOT NULL, hour INTEGER NOT NULL, checks INTEGER NOT NULL, good INTEGER NOT NULL,
  PRIMARY KEY (service, hour)) WITHOUT ROWID;
CREATE TABLE days (service TEXT NOT NULL, day INTEGER NOT NULL, checks INTEGER NOT NULL, good INTEGER NOT NULL,
  PRIMARY KEY (service, day)) WITHOUT ROWID;
CREATE TABLE outages (service TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER, reason TEXT NOT NULL,
  told_down INTEGER NOT NULL DEFAULT 0, told_up INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (service, started)) WITHOUT ROWID;
`;
/** Response times and the messages came next, and after them the table for your own additions. */
const SECOND = `
${FIRST.replace('up INTEGER NOT NULL)', "up INTEGER NOT NULL, reason TEXT NOT NULL DEFAULT '', ms INTEGER NOT NULL DEFAULT 0)")
    .replaceAll('good INTEGER NOT NULL,', 'good INTEGER NOT NULL, ms INTEGER NOT NULL,')}
CREATE TABLE messages (sent INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, accepted INTEGER NOT NULL,
  PRIMARY KEY (kind, text, sent)) WITHOUT ROWID;
`;
const THIRD = `${SECOND}
CREATE TABLE extras (name TEXT PRIMARY KEY, body TEXT NOT NULL) WITHOUT ROWID;
`;

const rows = (db: DatabaseSync, sql: string) => db.prepare(sql).all().map((row) => ({ ...row }));
const tables = (db: DatabaseSync) =>
  rows(db, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((row) => String(row.name));
/** Name, type and key of each column. The order and a default value can differ after an upgrade. */
const shape = (db: DatabaseSync) => Object.fromEntries(tables(db).map((table) => [table,
  rows(db, `SELECT name, type, "notnull", pk FROM pragma_table_info('${table}') ORDER BY name`)]));
const contents = (db: DatabaseSync) =>
  Object.fromEntries(tables(db).map((table) => [table, rows(db, `SELECT * FROM ${table}`)]));

const connect = (db: DatabaseSync) => ({
  file: () => db.exec(schema),
  command: (sql: string) => {
    if (!sql.startsWith('SELECT')) {
      db.exec(sql);
      return [];
    }
    return rows(db, sql);
  },
});

/** A row in each table that is there, with a value in each of its columns. */
function fill(db: DatabaseSync) {
  for (const table of tables(db)) {
    const columns = rows(db, `SELECT name, type FROM pragma_table_info('${table}')`);
    db.prepare(`INSERT INTO ${table} (${columns.map((column) => column.name)}) VALUES (${columns.map(() => '?')})`)
      .run(...columns.map((column) => (column.type === 'TEXT' ? 'shop' : 7)));
  }
}

const newest = new DatabaseSync(':memory:');
newest.exec(schema);

for (const [form, sql] of Object.entries({ first: FIRST, second: SECOND, third: THIRD, newest: schema })) {
  test(`the ${form} form of the tables becomes the newest one, with every row`, () => {
    const db = new DatabaseSync(':memory:');
    db.exec(sql);
    fill(db);
    const before = contents(db);

    upgrade(connect(db));

    assert.deepEqual(shape(db), shape(newest));
    for (const [table, old] of Object.entries(before)) {
      assert.deepEqual(contents(db)[table], old.map((row) => ({ ...contents(db)[table]![0], ...row })), table);
    }
    const after = contents(db);
    assert.deepEqual(upgrade(connect(db)), [], 'nothing is left to add');
    assert.deepEqual(contents(db), after);
  });
}

test('an upgrade that stopped halfway is finished by the next one', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(FIRST);
  db.exec("ALTER TABLE services ADD COLUMN reason TEXT NOT NULL DEFAULT ''");

  assert.deepEqual(upgrade(connect(db)), ['services.ms', 'hours.ms', 'days.ms']);
  assert.deepEqual(shape(db), shape(newest));
});

test('the added columns are empty, and the version before can still write', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(FIRST);
  fill(db);
  upgrade(connect(db));

  assert.deepEqual(rows(db, 'SELECT reason, ms FROM services'), [{ reason: '', ms: 0 }]);
  db.exec("INSERT INTO hours (service, hour, checks, good) VALUES ('shop', 8, 1, 1)");
  db.exec("INSERT OR REPLACE INTO services (id, checked, up) VALUES ('shop', 8, 1)");
});

test('nothing is altered when schema.sql did not run', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(FIRST);
  const before = shape(db);
  const sent: string[] = [];
  const { command } = connect(db);

  assert.throws(() => upgrade({ file: () => {}, command: (sql) => (sent.push(sql), command(sql)) }), /extras/);
  assert.deepEqual(sent.filter((sql) => !sql.startsWith('SELECT')), []);
  assert.deepEqual(shape(db), before);
});

const folders: string[] = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

/** Stands in for wrangler: runs the SQL in a file, answers like it does, and notes how it was called. */
const WRANGLER = `
const { appendFileSync, readFileSync } = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const args = process.argv.slice(2);
appendFileSync('calls', JSON.stringify(args) + '\\n');
const db = new DatabaseSync('database');
const value = (name) => args[args.indexOf(name) + 1];
if (args.includes('--file')) db.exec(readFileSync(value('--file'), 'utf8'));
else {
  const sql = value('--command');
  const results = sql.startsWith('SELECT') ? db.prepare(sql).all() : (db.exec(sql), []);
  console.log(JSON.stringify([{ results, success: true, meta: { duration: 0 } }]));
}
`;

/** Runs the script in a folder of its own, on a database that has every table but not every column. */
function run(args: string[], input = '') {
  const root = mkdtempSync(join(tmpdir(), 'upgrade-'));
  folders.push(root);
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'node_modules/wrangler/bin'), { recursive: true });
  writeFileSync(join(root, 'package.json'), '{ "type": "module" }');
  writeFileSync(join(root, 'node_modules/wrangler/bin/wrangler.js'), WRANGLER);
  writeFileSync(join(root, 'calls'), '');
  copyFileSync(join(import.meta.dirname, '../schema.sql'), join(root, 'schema.sql'));
  copyFileSync(join(import.meta.dirname, '../scripts/upgrade-db.ts'), join(root, 'scripts/upgrade-db.ts'));
  const db = new DatabaseSync(join(root, 'database'));
  db.exec(`${FIRST} ${THIRD.slice(THIRD.indexOf('CREATE TABLE messages'))}`);
  const before = shape(db);
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(root, 'scripts/upgrade-db.ts'), ...args],
    { input, encoding: 'utf8' });
  const calls: string[][] = readFileSync(join(root, 'calls'), 'utf8').trim().split('\n').filter(Boolean)
    .map((line) => JSON.parse(line));
  const now = shape(db);
  db.close();
  return { status, output: stdout + stderr, calls, before, now };
}

for (const args of [[], ['--local', '--remote'], ['--live']]) {
  test(`the command picks no database by itself: ${args.join(' ') || 'no flag'}`, () => {
    const { status, output, calls } = run(args, 'y\n');
    assert.equal(status, 1);
    assert.match(output, /--remote .* or --local/);
    assert.deepEqual(calls, []);
  });
}

for (const [answer, input] of Object.entries({ no: 'n\n', 'only Enter': '\n', nothing: '' })) {
  test(`the database at Cloudflare stays as it is when the answer is ${answer}`, () => {
    const { status, output, calls, before, now } = run(['--remote'], input);
    assert.equal(status, 1);
    assert.match(output, /Nothing was changed/);
    assert.deepEqual(calls, []);
    assert.deepEqual(now, before);
  });
}

for (const [where, input] of [['--remote', 'y\n'], ['--local', '']] as const) {
  test(`the command upgrades the database with ${where}`, () => {
    const { status, output, calls, now } = run([where], input);
    assert.equal(status, 0, output);
    assert.match(output, /Added services\.reason, services\.ms, hours\.ms, days\.ms\./);
    assert.deepEqual(now, shape(newest));
    for (const call of calls) assert.deepEqual(call.slice(0, 4), ['d1', 'execute', 'DB', where]);
    // The script has asked already, and a second question could be answered with no.
    assert.ok(calls[0]!.includes('--yes'));
  });
}

test('each command finds the database by its binding, so it can have any name', () => {
  for (const file of ['package.json', 'docs/setup.md']) {
    const text = readFileSync(join(import.meta.dirname, '..', file), 'utf8');
    const names = [...text.matchAll(/wrangler d1 (?:execute|export) (\S+)/g)].map((match) => match[1]);
    assert.ok(names.length, file);
    assert.deepEqual(names.filter((name) => name !== 'DB'), [], file);
  }
});
