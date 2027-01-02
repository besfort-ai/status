import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const OLD = '0ld0ld00-1111-2222-3333-444444444444';
const NEW = '1234abcd-5678-90ef-1234-567890abcdef';
const BINDING = '{\n  "version_metadata": { "binding": "VERSION" },\n}\n';

const folders: string[] = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

/** A copy of one script in a folder of its own, with programs that stand in for the real ones. */
function copy(script: string, config: string, programs: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'script-'));
  folders.push(root);
  for (const folder of ['scripts', 'public', 'bin']) mkdirSync(join(root, folder));
  copyFileSync(`scripts/${script}`, join(root, 'scripts', script));
  chmodSync(join(root, 'scripts', script), 0o755);
  writeFileSync(join(root, 'public/style.css'), 'body {}\n');
  writeFileSync(join(root, 'wrangler.jsonc'), config);
  for (const [name, body] of Object.entries(programs)) {
    writeFileSync(join(root, 'bin', name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  }
  return root;
}

function start(root: string, script: string, args: string[], env: Record<string, string>) {
  const child = spawn(join(root, 'scripts', script), args, {
    env: { PATH: `${join(root, 'bin')}:${process.env.PATH}`, ...env },
  });
  let output = '';
  child.stdout.on('data', (data) => (output += data));
  child.stderr.on('data', (data) => (output += data));
  return new Promise<{ code: number | null; output: string }>((done) => child.on('close', (code) => done({ code, output })));
}

/** Runs the check against a local server that answers with one version per try, and then stays with the last. */
async function check(versions: (string | undefined)[], env: Record<string, string>, config = BINDING) {
  // Waiting between two tries takes no time here.
  const root = copy('check-live.sh', config, { sleep: ':' });
  let tries = 0;
  const server = createServer((request, response) => {
    if (request.url === '/style.css') return response.end('body {}\n');
    const version = versions[Math.min(tries++, versions.length - 1)];
    // Like the Worker: only who names the whole id of the version that answers learns it.
    if (version && request.headers['x-version'] === version) response.setHeader('x-version', version.slice(0, 8));
    response.end('<title>Example status: All systems operational</title>');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const result = await start(root, 'check-live.sh', [address], env);
  server.close();
  return { ...result, tries };
}

test('the check waits until the new version answers', async () => {
  const { code, output, tries } = await check([OLD, OLD, NEW], { VERSION_ID: NEW });
  assert.equal(code, 0, output);
  assert.equal(tries, 3);
});

test('the check fails when only the old version answers', async () => {
  const { code, output, tries } = await check([OLD], { VERSION_ID: NEW });
  assert.equal(code, 1, output);
  assert.equal(tries, 12);
});

test('the check fails when the answer names no version', async () => {
  const { code, output } = await check([undefined], { VERSION_ID: NEW });
  assert.equal(code, 1, output);
});

test('the check needs no version when none is handed to it', async () => {
  const { code, output, tries } = await check([OLD], {});
  assert.equal(code, 0, output);
  assert.equal(tries, 1);
});

test('the check needs no version from a copy without the version binding', async () => {
  const config = '{\n  // "version_metadata": { "binding": "VERSION" },\n}\n';
  const { code, output, tries } = await check([undefined], { VERSION_ID: NEW }, config);
  assert.equal(code, 0, output);
  assert.equal(tries, 1);
});

test('the deploy hands its version id to the next step', async () => {
  const root = copy('deploy.sh', BINDING, { npx: ':', jq: `echo ${NEW}` });
  const file = join(root, 'env');
  const { code, output } = await start(root, 'deploy.sh', [], { GITHUB_ENV: file });
  assert.equal(code, 0, output);
  assert.equal(readFileSync(file, 'utf8'), `VERSION_ID=${NEW}\n`);
});

test('the deploy also works outside of GitHub Actions', async () => {
  const root = copy('deploy.sh', BINDING, { npx: ':', jq: `echo ${NEW}` });
  const { code, output } = await start(root, 'deploy.sh', [], {});
  assert.equal(code, 0, output);
});

for (const [run, npx, expected] of [
  ['a good', ':', 0],
  ['a failed', 'exit 1', 1],
] as const) {
  test(`the deploy leaves no temporary file after ${run} run`, async () => {
    const root = copy('deploy.sh', BINDING, { npx, jq: `echo ${NEW}` });
    const temporary = join(root, 'tmp');
    mkdirSync(temporary);
    const { code, output } = await start(root, 'deploy.sh', [], { TMPDIR: temporary });
    assert.equal(code, expected, output);
    assert.deepEqual(readdirSync(temporary), []);
  });
}
