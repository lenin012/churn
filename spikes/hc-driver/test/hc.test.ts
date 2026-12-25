import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { connect, events, openRpc, type HcEvent, type Snapshot, type Terminal } from '../src/hc.ts';

// Names are shared by everyone on the hc core, so each run needs its own.
const runId = Date.now().toString(36);
const prefix = `sfspk-${runId}`;
const labels = { 'sf.spike': 'hc-driver', 'sf.run': runId };
const labelFlags = Object.entries(labels).flatMap(([key, value]) => ['--label', `${key}=${value}`]);
const cwd = process.cwd();
const fixture = (file: string) => fileURLToPath(new URL(`fixtures/${file}`, import.meta.url));
const tsx = ['--import', 'tsx'];

const hc = connect();
const rpc = openRpc();

// Approach B: one CLI call per action.
async function cli(...args: string[]) {
  try {
    const { stdout } = await promisify(execFile)('hc', args);
    return { code: 0, body: JSON.parse(stdout) };
  } catch (error: any) {
    return { code: error.code as number, body: JSON.parse(error.stderr) };
  }
}

function cliEvents() {
  const child = spawn('hc', ['events', '--json', ...labelFlags], { stdio: ['ignore', 'pipe', 'inherit'] });
  const lines: any[] = [];
  createInterface({ input: child.stdout }).on('line', (line) => lines.push(JSON.parse(line)));
  return { lines, stop: () => child.kill() };
}

function subscribe() {
  const abort = new AbortController();
  const seen: ((Snapshot | HcEvent) & { at: number })[] = [];
  const done = (async () => {
    for await (const event of events(labels, abort.signal)) seen.push({ ...event, at: Date.now() });
  })();
  return { seen, stop: () => (abort.abort(), done) };
}

async function until<T>(probe: () => T | undefined | false | Promise<T | undefined | false>, ms = 10_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = await probe();
    if (found) return found;
    assert.ok(Date.now() < deadline, `timed out: ${probe}`);
    await sleep(50);
  }
}

const finished = (address: string) =>
  until(async () => {
    const terminal = await hc.get(address);
    return terminal.state === 'finished' && terminal;
  }, 40_000);

const run = (name: string, ...argv: string[]) => hc.run({ argv, name: `${prefix}-${name}`, cwd, labels });
const sh = (name: string, script: string) => run(name, 'sh', '-c', script);
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

function sample(file: string, value: unknown) {
  if (process.env.HC_SAMPLES) writeFileSync(new URL(`../samples/${file}`, import.meta.url), JSON.stringify(value, null, 2) + '\n');
}

after(async () => {
  for (const terminal of await hc.list(labels)) {
    if (terminal.state === 'live') await hc.kill(terminal.address);
    await hc.remove(terminal.address);
  }
  assert.deepEqual(await hc.list(labels), []);
  hc.close();
  rpc.close();
});

test('1-3: start, follow events to exit, read output', async () => {
  const rpcEvents = subscribe();
  const cliStream = cliEvents();
  await until(() => rpcEvents.seen.length && cliStream.lines.length);

  const started = await sh('exit', 'echo started; sleep 2; echo finished; exit 3');
  sample('run-result.json', started);
  assert.equal(started.state, 'live');
  assert.equal(started.cwd, cwd);
  assert.equal(started.parent, null);

  const end = await until(() => rpcEvents.seen.find((e) => e.type === 'finished'));
  assert.equal(end.type === 'finished' && end.data.exit_code, 3);
  console.log(`finished event arrived ${end.at - (end.type === 'finished' ? end.data.finished_ms! : 0)} ms after exit`);
  const mine = rpcEvents.seen.filter((e) => e.type !== 'snapshot' && e.terminal === started.address);
  assert.equal(mine[0].type, 'created');
  assert.equal(mine.at(-1)!.type, 'finished');
  assert.deepEqual(mine.map((e) => e.type !== 'snapshot' && e.seq), mine.map((e) => e.type !== 'snapshot' && e.seq).toSorted());
  await until(() => cliStream.lines.some((l) => l.params?.type === 'finished'));
  sample('events-rpc.json', rpcEvents.seen.map(({ at, ...event }) => event));
  sample('events-cli.json', cliStream.lines);
  // `hc events --json` sends the snapshot bare and every later line as a JSON-RPC notification.
  assert.ok(Array.isArray(cliStream.lines[0].terminals));
  assert.equal(cliStream.lines[1].method, 'event');

  const output = await rpc.request('terminal.read', { terminal: started.address });
  sample('read-result.json', output);
  assert.deepEqual(output, { text: 'started\nfinished', complete: true, how: 'screen' });
  assert.deepEqual((await cli('read', started.address, '--json')).body, output);

  await rpcEvents.stop();
  cliStream.stop();
});

test('env and cwd come from the request, not from the caller', async () => {
  const withEnv = await hc.run({ argv: ['sh', '-c', 'echo "FOO=$FOO"'], name: `${prefix}-env`, cwd, labels, env: { FOO: 'rpc' } });
  await finished(withEnv.address);
  assert.equal(await hc.read(withEnv.address), 'FOO=rpc');

  process.env.FOO = 'cli-caller';
  const viaCli = await cli('run', '--bg', '--json', '--no-notify', '--no-parent', '--name', `${prefix}-envcli`, ...labelFlags, '--', 'sh', '-c', 'echo "FOO=$FOO"');
  delete process.env.FOO;
  await finished(viaCli.body.address);
  assert.equal(await hc.read(viaCli.body.address), 'FOO=');
});

test('4: look up by name and label; names are unique among live terminals only', async () => {
  const first = await run('name', 'sleep', '30');
  assert.equal((await hc.get(`${prefix}-name`)).address, first.address);
  assert.ok((await hc.list(labels)).some((t) => t.address === first.address));

  await assert.rejects(run('name', 'true'), { kind: 'name_taken' });
  const taken = await cli('run', '--bg', '--json', '--name', `${prefix}-name`, ...labelFlags, '--', 'true');
  sample('error-name-taken-cli.json', taken);
  assert.equal(taken.body.error.kind, 'name_taken');

  await hc.kill(first.address);
  const second = await run('name', 'true');
  assert.notEqual(second.address, first.address);
  await finished(second.address);
  const sameName = (await hc.list(labels)).filter((t) => t.name === `${prefix}-name`);
  assert.equal(sameName.length, 2);
  assert.equal((await hc.get(`${prefix}-name`)).address, second.address);

  // CLI `ls` and `run` return a summary without labels or pid; `get` returns the full record.
  const listed = await cli('ls', '--all', '--json', ...labelFlags);
  sample('ls-cli.json', listed.body);
  assert.equal(listed.body.terminals[0].labels, undefined);
  assert.deepEqual((await cli('get', second.address, '--json')).body.labels, labels);

  await assert.rejects(hc.get(`${prefix}-nobody`), { kind: 'not_found' });
  assert.equal((await cli('get', `${prefix}-nobody`, '--json')).code, 3);
  await assert.rejects(run('Bad Name', 'true'), { kind: 'invalid_params' });
  await assert.rejects(run('nobin', '/no/such/bin'), { kind: 'spawn_failed' });
});

test('5: a terminal outlives the Node process that started it', async () => {
  const { stdout } = await promisify(execFile)(process.execPath, [...tsx, fixture('starter.ts'), `${prefix}-outlive`, runId]);
  const address = stdout.trim();
  // This test process is the second Node process.
  assert.equal((await hc.get(address)).state, 'live');
  const reattached = subscribe();
  const end = await until(() => reattached.seen.find((e) => e.type === 'finished' && e.terminal === address), 40_000);
  assert.equal(end.type === 'finished' && end.data.exit_code, 0);
  await reattached.stop();
});

test('5: which ways of starting survive the starting terminal ending', async () => {
  const parent = await run('parent', process.execPath, fixture('variants.mjs'), prefix, runId);
  await finished(parent.address);
  await sleep(1000);
  const byName = new Map((await hc.list(labels)).map((t) => [t.name, t]));
  const outcome = (variant: string) => {
    const t = byName.get(`${prefix}-${variant}`)!;
    return [t.parent === parent.address, t.die_with_parent, t.state];
  };
  assert.deepEqual(outcome('default'), [true, true, 'finished']);
  assert.equal(byName.get(`${prefix}-default`)!.reason, 'killed');
  assert.deepEqual(outcome('outlive'), [true, false, 'live']);
  for (const variant of ['noparent', 'unsetid', 'unsethc']) assert.deepEqual(outcome(variant), [false, false, 'live']);

  // Over RPC only an explicit `caller` creates the parent link.
  const linked = await rpc.request<Terminal>('terminal.run', {
    argv: ['sleep', '30'], name: `${prefix}-caller`, labels, caller: byName.get(`${prefix}-noparent`)!.address, no_notify: true,
  });
  assert.equal(linked.die_with_parent, true);
  const unlinked = await rpc.request<Terminal>('terminal.run', { argv: ['sleep', '30'], name: `${prefix}-nocaller`, labels });
  assert.deepEqual([unlinked.parent, unlinked.die_with_parent, unlinked.cwd], [null, false, '/']);
});

test('5: terminals survive SIGKILL of the daemon, and its hc children exit', async () => {
  const daemon = spawn(process.execPath, [...tsx, fixture('daemon.ts'), `${prefix}-daemon`, runId], { stdio: ['ignore', 'pipe', 'inherit'] });
  const line = await new Promise<string>((resolve) => createInterface({ input: daemon.stdout }).once('line', resolve));
  const { address, cliEventsPid } = JSON.parse(line);
  const hcChildren = execFileSync('pgrep', ['-P', String(daemon.pid), '-f', 'hc connect'], { encoding: 'utf8' }).trim().split('\n').map(Number);
  assert.equal(hcChildren.length, 2);

  const killedAt = Date.now();
  daemon.kill('SIGKILL');
  await until(() => !hcChildren.some(alive), 20_000);
  console.log(`hc connect children gone ${Date.now() - killedAt} ms after SIGKILL`);
  assert.equal((await hc.get(address)).state, 'live');

  const cliExited = await until(() => !alive(cliEventsPid), 35_000).catch(() => false);
  console.log(`hc events child ${cliExited ? `gone ${Date.now() - killedAt} ms` : 'still alive 35 s'} after SIGKILL`);
  if (!cliExited) process.kill(cliEventsPid);
});

test('6: a new subscriber learns of an exit it missed', async () => {
  const terminal = await sh('gap', 'sleep 1; exit 7');
  const before = subscribe();
  await until(() => before.seen.length);
  await before.stop();
  await finished(terminal.address);

  const later = subscribe();
  const snapshot = await until(() => later.seen[0]);
  await later.stop();
  assert.equal(snapshot.type, 'snapshot');
  const found = snapshot.type === 'snapshot' && snapshot.terminals.find((t) => t.address === terminal.address);
  assert.ok(found, 'snapshot includes finished terminals');
  assert.deepEqual([found.state, found.exit_code], ['finished', 7]);
  sample('snapshot-after-gap.json', found);
  assert.equal((await hc.list(labels)).find((t) => t.address === terminal.address)!.exit_code, 7);
  assert.equal((await hc.get(terminal.address)).exit_code, 7);
});

test('7: send text and keys', async () => {
  const cat = await run('cat', 'cat');
  const sent = await hc.send(cat.address, 'hello');
  sample('send-result.json', sent);
  assert.deepEqual(sent, { turn: 0, status: null, started: null });
  await until(async () => (await hc.read(cat.address)) === 'hello\nhello');
  await assert.rejects(hc.remove(cat.address), { kind: 'live' });
  await assert.rejects(rpc.request('terminal.send', { terminal: cat.address, text: 'x', if: 'idle' }), { kind: 'status_mismatch' });

  const keys = await rpc.request('terminal.keys', { terminal: cat.address, keys: ['ctrl+d'] });
  sample('keys-result.json', keys);
  assert.equal((await finished(cat.address)).exit_code, 0);

  await assert.rejects(hc.send(cat.address, 'late'), { kind: 'finished' });
  const late = await cli('send', cat.address, 'late', '--json');
  sample('error-send-finished-cli.json', late);
  assert.equal(late.code, 11);
  assert.equal((await hc.kill(cat.address)).exit_code, 0);
  assert.deepEqual(await hc.remove(cat.address), { removed: cat.address });

  const killed = await hc.kill((await run('kill', 'cat')).address);
  sample('kill-result.json', killed);
  assert.equal(killed.state, 'finished');
});

test('8: wait for exit, timeout and output', async () => {
  const cat = await run('wait', 'cat');
  const timeout = await rpc.request('terminal.wait', { terminal: cat.address, timeout: 1 });
  assert.deepEqual([timeout.ended, timeout.reason], [false, 'timeout']);

  const waiting = rpc.request('terminal.wait', { terminal: cat.address, output: 'needle', timeout: 10 });
  await sleep(500);
  await hc.send(cat.address, 'needle');
  const output = await waiting;
  assert.deepEqual([output.ended, output.reason], [true, 'output']);

  const exiting = await sh('waitexit', 'sleep 1; exit 3');
  const exit = await rpc.request('terminal.wait', { terminal: exiting.address, timeout: 10 });
  assert.deepEqual([exit.ended, exit.reason, exit.exit_code], [true, 'exit', 3]);
  const viaCli = await cli('wait', exiting.address, '--json');
  assert.equal(viaCli.code, 0);
  assert.deepEqual(viaCli.body, exit);
  sample('wait-results.json', { exit, timeout, output });
});

test('9: labels change after start and filter together', async () => {
  const stream = subscribe();
  await until(() => stream.seen.length);
  const terminal = await run('label', 'sleep', '30');
  await rpc.request('terminal.label', { terminal: terminal.address, labels: { 'sf.phase': 'one' } });
  await rpc.request('terminal.label', { terminal: terminal.address, labels: { 'sf.phase': 'two' } });
  const both = await hc.list({ 'sf.run': runId, 'sf.phase': 'two' });
  assert.deepEqual(both.map((t) => t.address), [terminal.address]);
  assert.deepEqual(await hc.list({ 'sf.run': runId, 'sf.phase': 'one' }), []);
  const removed = await rpc.request<Terminal>('terminal.label', { terminal: terminal.address, labels: { 'sf.phase': '' } });
  assert.equal(removed.labels['sf.phase'], undefined);
  await until(() => stream.seen.filter((e) => e.type === 'labels').length >= 3);
  sample('events-labels.json', stream.seen.filter((e) => e.type === 'labels').map(({ at, ...event }) => event));
  await stream.stop();
});

test('title, keep and removed events', async () => {
  const stream = subscribe();
  await until(() => stream.seen.length);
  const terminal = await sh('title', `printf '\\033]0;sf-title\\007'; sleep 30`);
  await rpc.request('terminal.keep', { terminal: terminal.address, keep: true });
  await rpc.request('terminal.keep', { terminal: terminal.address, keep: false });
  await until(() => stream.seen.some((e) => e.type === 'title'));
  await hc.kill(terminal.address);
  await hc.remove(terminal.address);
  await until(() => stream.seen.some((e) => e.type === 'removed'));
  const mine = stream.seen.filter((e) => e.type !== 'snapshot' && e.terminal === terminal.address).map(({ at, ...event }) => event);
  sample('events-title-keep-removed.json', mine);
  assert.ok(mine.some((e) => e.type === 'keep'));
  await stream.stop();
});

test('a subscribed connection answers no further requests', async () => {
  const single = openRpc();
  await single.request('events.subscribe', { labels });
  const reply = await Promise.race([single.request('terminal.list').then(() => 'answered'), sleep(2000, 'silent')]);
  assert.equal(reply, 'silent');
  single.close();
});

test('11: documents are versioned and persist across connections', async () => {
  const name = 'sf.spike.hc-driver';
  const watcher = openRpc();
  const stream = spawn('hc', ['events', '--json', '--doc', name], { stdio: ['ignore', 'pipe', 'inherit'] });
  const lines: any[] = [];
  createInterface({ input: stream.stdout }).on('line', (line) => lines.push(JSON.parse(line)));
  await until(() => lines.length);

  const start = await rpc.request('doc.get', { name });
  const set = await rpc.request('doc.set', { name, version: start.version, value: { n: 1 } });
  const got = await watcher.request('doc.get', { name });
  assert.deepEqual(got, { value: { n: 1 }, version: set.version });
  const updated = await watcher.request('doc.set', { name, version: got.version, value: { n: 2 } });
  assert.equal(updated.version, set.version + 1);
  await assert.rejects(rpc.request('doc.set', { name, version: set.version, value: { n: 3 } }), { kind: 'conflict' });
  await rpc.request('doc.set', { name, version: updated.version, value: null });
  const deleted = await rpc.request('doc.get', { name });
  assert.equal(deleted.value, null);
  await until(() => lines.filter((l) => l.params?.type === 'doc').length >= 3);
  sample('doc.json', { start, set, got, updated, deleted, events: lines.slice(1) });
  stream.kill();
  watcher.close();
});
