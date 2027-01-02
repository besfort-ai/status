// The sender of the Relay heartbeat, against a local server and with a systemctl that stands in for the real one.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
