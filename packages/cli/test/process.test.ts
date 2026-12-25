import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { until } from "../../daemon/test/runtime/fakes.ts";
import { cli, program, read, world, type World } from "./helpers.ts";

/** `hc connect` with no terminals. */
const fakeHc = `
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  const result = method === "events.subscribe" ? { seq: 0, terminals: [] } : { terminals: [] };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
});
`;

async function run(t: TestContext, w: World) {
  const child = spawn(process.execPath, [cli, "daemon", "run"], { env: w.env, cwd: w.root });
  const output = { text: "" };
  child.stdout.on("data", (chunk) => (output.text += chunk));
  child.stderr.on("data", (chunk) => (output.text += chunk));
  const exit = new Promise<number | null>((done) => child.on("close", done));
  t.after(async () => {
    child.kill("SIGKILL");
    await exit;
  });
  await until(() => /listens on/.test(output.text) || child.exitCode !== null, 20_000);
  assert.match(output.text, /listens on/);
  return { child, exit };
}

test("the daemon process", async (t) => {
  const w = await world(t);
  writeFileSync(join(w.bin, "fake-hc.cjs"), fakeHc);
  program(w.bin, "hc", `exec '${process.execPath}' '${join(w.bin, "fake-hc.cjs")}'`);
  const first = await run(t, w);
  const sfPath = join(w.state, "bin/sf");
  assert.equal(statSync(sfPath).mode & 0o777, 0o700);

  const second = await w.sf(["daemon", "run"]);
  assert.equal(second.code, 1);
  assert.equal(second.stderr, `sf: the daemon lock is held by pid ${first.child.pid}\n`);

  // With an empty PATH, no SF_* variable, and from another directory.
  const bare = { env: { PATH: "" }, cwd: "/", command: [sfPath] };
  const pid = await w.sf(["daemon", "pid"], bare);
  assert.deepEqual([pid.stdout, pid.stderr], [`${first.child.pid}\n`, ""]);
  const status = await w.sf(["daemon", "status"], bare);
  assert.equal(status.stdout, `sf: running, pid ${first.child.pid}, http://127.0.0.1:${w.port}\n`);

  first.child.kill("SIGKILL");
  await first.exit;
  assert.equal((await w.sf(["daemon", "status"])).code, 1);

  const next = await run(t, w);
  next.child.kill("SIGTERM");
  assert.equal(await next.exit, 0);
  assert.throws(() => read(join(w.state, "daemon.lock")), /ENOENT/);
});
