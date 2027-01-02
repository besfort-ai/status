// The sender of the Relay heartbeat, against a local server and with a systemctl that stands in for the real one,
// and its installer, which writes into a folder of its own instead of the system.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';

const folder = mkdtempSync(join(tmpdir(), 'heartbeat-'));
after(() => rmSync(folder, { recursive: true, force: true }));
// relay.service is running and stopped.service is not. For broken.service systemd can't be reached, and it knows no other unit.
writeFileSync(
  join(folder, 'systemctl'),
  `#!/usr/bin/env bash
case "$*" in
  'is-active --quiet -- relay.service') ;;
  'show --property=LoadState --value -- stopped.service') echo loaded ;;
  'show --property=LoadState --value -- broken.service') exit 1 ;;
  'show --property=LoadState --value -- '*) echo not-found ;;
  *) exit 3 ;;
esac
`,
  { mode: 0o755 },
);

/** Runs the sender against a local server that answers every request with `status`, or hangs up when it is 0. */
async function send({ unit = 'relay.service', mode = 0o600, status = 204, address = '', slash = '', env = {} as NodeJS.ProcessEnv } = {}) {
  const key = join(folder, 'key');
  rmSync(key, { force: true });
  writeFileSync(key, 'Authorization: Bearer made-up-key\n');
  chmodSync(key, mode);
  const requests: { method: string | undefined; url: string | undefined; headers: IncomingHttpHeaders; body: string }[] = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push({ method: request.method, url: request.url, headers: request.headers, body });
    if (status) response.writeHead(status).end();
    else request.socket.destroy();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const child = spawn(resolve('heartbeat/heartbeat.sh'), [], {
    env: {
      PATH: `${folder}:${process.env.PATH}`,
      STATUS_ADDRESS: address || `http://127.0.0.1:${(server.address() as AddressInfo).port}${slash}`,
      RELAY_UNIT: unit,
      KEY_FILE: key,
      ...env,
    },
  });
  let output = '';
  child.stdout.on('data', (data) => (output += data));
  child.stderr.on('data', (data) => (output += data));
  const code = await new Promise<number | null>((done) => child.on('close', done));
  server.close();
  return { code, output, requests };
}

test('a running Relay sends an empty POST with the key', async () => {
  const { code, output, requests } = await send({ slash: '/' });
  assert.equal(code, 0, output);
  assert.equal(requests.length, 1);
  const { method, url, headers, body } = requests[0]!;
  assert.deepEqual([method, url, headers.authorization, body], ['POST', '/heartbeat', 'Bearer made-up-key', '']);
});

test('nothing is sent while the Relay is not running', async () => {
  const { code, output, requests } = await send({ unit: 'stopped.service' });
  assert.equal(code, 0, output);
  assert.equal(requests.length, 0);
});

test('a unit that systemd does not know, or a systemd that does not answer, is a failure', async () => {
  for (const unit of ['mistyped.service', 'broken.service']) {
    const { code, output, requests } = await send({ unit });
    assert.equal(code, 1, output);
    assert.match(output, new RegExp(unit));
    assert.equal(requests.length, 0);
  }
});

test('a setting that is missing is named', async () => {
  for (const name of ['STATUS_ADDRESS', 'RELAY_UNIT', 'KEY_FILE']) {
    const { code, output, requests } = await send({ env: { [name]: undefined } });
    assert.notEqual(code, 0, output);
    assert.match(output, new RegExp(`${name}: is not set`));
    assert.equal(requests.length, 0);
  }
});

test('a missing key file is a failure', async () => {
  const { code, output, requests } = await send({ env: { KEY_FILE: join(folder, 'no-key') } });
  assert.equal(code, 1, output);
  assert.match(output, /key file is missing/);
  assert.equal(requests.length, 0);
});

test('a server that does not answer is a failure', async () => {
  const { code, output, requests } = await send({ status: 0 });
  assert.equal(code, 1, output);
  assert.match(output, /did not answer/);
  assert.equal(requests.length, 1);
});

test('a key that others can read is not used', async () => {
  for (const mode of [0o640, 0o604]) {
    const { code, output, requests } = await send({ mode });
    assert.equal(code, 1, output);
    assert.match(output, /only its user/);
    assert.equal(requests.length, 0);
  }
});

test('any answer but 204 is a failure, and the key stays out of the output', async () => {
  for (const status of [200, 302, 404, 500]) {
    const { code, output } = await send({ status });
    assert.equal(code, 1, output);
    assert.match(output, new RegExp(`${status}`));
    assert.doesNotMatch(output, /made-up-key/);
  }
});

test('the key is not sent without encryption', async () => {
  // In the last two, 127.0.0.1 is only the user name.
  for (const address of ['http://status.example.com', 'http://127.0.0.1:x@status.invalid', 'http://127.0.0.1:1@status.invalid']) {
    const { code, output } = await send({ address });
    assert.equal(code, 1, output);
    assert.match(output, /must start with https/);
  }
});

test('the timer sends at least every 5 minutes', () => {
  const timer = readFileSync('heartbeat/status-heartbeat.timer', 'utf8');
  const minutes = Number(/^OnCalendar=\*:0\/(\d+)$/m.exec(timer)?.[1]);
  assert.ok(minutes > 0 && minutes <= 5, timer);
});

/** Runs the installer into an empty folder, or again into the `root` of an earlier run, with stand-ins for the commands that need root. */
async function install({ args = ['https://status.example.com', 'relay.service'], input = 'made-up-key\n', fails = '', root = '' } = {}) {
  const again = root !== '';
  root ||= mkdtempSync(join(folder, 'root-'));
  const bin = join(root, 'stand-ins');
  mkdirSync(bin, { recursive: true });
  const calls = join(root, 'calls');
  writeFileSync(calls, '');
  // `id` finds the user only after an earlier run. The others only note how they were called.
  for (const name of ['id', 'useradd', 'chown', 'systemctl']) {
    const end = name === 'id' ? `exit ${again ? 0 : 1}` : `[[ "${name} $*" != "$FAILS" ]]`;
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\necho "${name} $*" >>"$CALLS"\n${end}\n`, { mode: 0o755 });
  }
  const child = spawn(resolve('heartbeat/install.sh'), args, {
    env: { PATH: `${bin}:${process.env.PATH}`, DESTDIR: root, CALLS: calls, FAILS: fails },
  });
  let output = '';
  child.stdout.on('data', (data) => (output += data));
  child.stderr.on('data', (data) => (output += data));
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  const code = await new Promise<number | null>((done) => child.on('close', done));
  return { code, output, root, calls: readFileSync(calls, 'utf8').trim().split('\n') };
}

const mode = (path: string) => statSync(path).mode & 0o777;

test('one command installs the sender, stores the key for its user alone and starts the timer', async () => {
  // The key alone, or the line as it is in the key file, with or without a line end.
  for (const input of ['made-up-key\n', 'Authorization: Bearer made-up-key\r\n', 'made-up-key']) {
    const { code, output, root, calls } = await install({ input });
    assert.equal(code, 0, output);
    const key = join(root, 'etc/status-heartbeat/key');
    assert.equal(readFileSync(key, 'utf8'), 'Authorization: Bearer made-up-key\n');
    assert.equal(mode(key), 0o400);
    assert.equal(readFileSync(join(root, 'etc/status-heartbeat/env'), 'utf8'), 'STATUS_ADDRESS=https://status.example.com\nRELAY_UNIT=relay.service\n');
    assert.equal(mode(join(root, 'usr/local/bin/status-heartbeat')), 0o755);
    for (const unit of ['service', 'timer']) {
      const name = `status-heartbeat.${unit}`;
      assert.equal(readFileSync(join(root, 'etc/systemd/system', name), 'utf8'), readFileSync(`heartbeat/${name}`, 'utf8'));
    }
    assert.deepEqual(calls, [
      'id -u status-heartbeat',
      'useradd --system --no-create-home --shell /usr/sbin/nologin status-heartbeat',
      `chown status-heartbeat ${key}.new`,
      'systemctl daemon-reload',
      'systemctl start status-heartbeat.service',
      'systemctl enable status-heartbeat.timer',
      'systemctl restart status-heartbeat.timer',
    ]);
    // The key is in its file and nowhere else.
    assert.doesNotMatch(output + calls.join(), /made-up-key/);
  }
});

test('the installer changes nothing when the address, the service or the key is wrong', async () => {
  const good = ['https://status.example.com', 'relay.service'];
  for (const wrong of [
    { args: [] },
    { args: ['http://status.example.com', 'relay.service'] },
    { args: [good[0]!, 'relay.service\nKEY_FILE=/tmp/other'] },
    { input: '' },
    { input: 'two words\n' },
  ]) {
    const { code, output, root, calls } = await install(wrong);
    assert.equal(code, 1, output);
    assert.deepEqual(calls, ['']);
    assert.ok(!existsSync(join(root, 'etc')));
  }
});

test('the timer is not switched on when the first heartbeat fails', async () => {
  const { code, output, calls } = await install({ fails: 'systemctl start status-heartbeat.service' });
  assert.equal(code, 1, output);
  assert.match(output, /journalctl -u status-heartbeat\.service/);
  assert.equal(calls.at(-1), 'systemctl start status-heartbeat.service');
});

const other = { args: ['https://other.example.com', 'other.service'], input: 'other-key\n' };
const settings = (root: string) => ['env', 'key'].map((name) => readFileSync(join(root, 'etc/status-heartbeat', name), 'utf8'));

test('running the installer again replaces the settings and the key, with the timer off until a run worked', async () => {
  const { root } = await install();
  const { code, output, calls } = await install({ ...other, root });
  assert.equal(code, 0, output);
  const key = join(root, 'etc/status-heartbeat/key');
  assert.deepEqual(settings(root), ['STATUS_ADDRESS=https://other.example.com\nRELAY_UNIT=other.service\n', 'Authorization: Bearer other-key\n']);
  assert.equal(mode(key), 0o400);
  assert.ok(!existsSync(`${key}.new`));
  assert.deepEqual(calls, [
    'systemctl disable --now status-heartbeat.timer',
    'systemctl stop status-heartbeat.service',
    'id -u status-heartbeat',
    `chown status-heartbeat ${key}.new`,
    'systemctl daemon-reload',
    'systemctl start status-heartbeat.service',
    'systemctl enable status-heartbeat.timer',
    'systemctl restart status-heartbeat.timer',
  ]);
  assert.doesNotMatch(output + calls.join(), /other-key/);
});

test('when the first run after a change fails, a timer that was on stays off', async () => {
  const { root } = await install();
  const { code, output, calls } = await install({ ...other, root, fails: 'systemctl start status-heartbeat.service' });
  assert.equal(code, 1, output);
  assert.match(output, /the timer is off/);
  assert.equal(calls[0], 'systemctl disable --now status-heartbeat.timer');
  assert.equal(calls.at(-1), 'systemctl start status-heartbeat.service');
});

test('a timer that cannot be switched off keeps its settings and key', async () => {
  const { root } = await install();
  const before = settings(root);
  const { code, output, calls } = await install({ ...other, root, fails: 'systemctl disable --now status-heartbeat.timer' });
  assert.equal(code, 1, output);
  assert.match(output, /settings and the key were not changed/);
  assert.deepEqual(calls, ['systemctl disable --now status-heartbeat.timer']);
  assert.deepEqual(settings(root), before);
});

test('the installer leaves the mode of shared folders alone', async () => {
  const { root } = await install();
  const shared = ['usr/local/bin', 'etc/systemd/system'].map((path) => join(root, path));
  for (const path of shared) chmodSync(path, 0o775);
  const { code, output } = await install({ root });
  assert.equal(code, 0, output);
  assert.deepEqual(shared.map(mode), [0o775, 0o775]);
  assert.equal(mode(join(root, 'etc/status-heartbeat')), 0o755);
});
