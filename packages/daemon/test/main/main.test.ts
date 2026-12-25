import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { startDaemon } from "../../src/main.ts";
import { FakeHc, FakeWt, tempRoot } from "../runtime/fakes.ts";

const cli = fileURLToPath(new URL("../../../cli/src/main.ts", import.meta.url));
const example = fileURLToPath(new URL("../../../definition/test/fixtures/example", import.meta.url));

function world(t: TestContext) {
  const root = tempRoot(t);
  const env = { HOME: join(root, "home"), SF_STATE_DIR: join(root, "state"), SF_CONFIG_DIR: join(root, "it's config") };
  const repo = join(root, "repo");
  cpSync(example, repo, { recursive: true });
  mkdirSync(env.SF_CONFIG_DIR);
  const configure = (port: number) =>
    writeFileSync(join(env.SF_CONFIG_DIR, "config.yaml"), `port: ${port}\nfactories:\n  - path: ${repo}\n`);
  const start = () =>
    startDaemon({ env, cli, hc: new FakeHc(), wt: new FakeWt(join(root, "worktrees")), log: () => {} });
  return { root, env, repo, configure, start };
}

const randomPort = () => 20_000 + Math.floor(Math.random() * 20_000);

test("starts, registers the checkouts, and serves; stop lets the next one start", async (t) => {
  const w = world(t);
  w.configure(randomPort());
  const daemon = await w.start();
  const token = readFileSync(join(w.env.SF_STATE_DIR, "token"), "utf8").trim();
  const state = await fetch(`http://127.0.0.1:${daemon.port}/api/state`, { headers: { authorization: `Bearer ${token}` } });
  assert.deepEqual((await state.json()).factories, [{ id: "sf", name: "sf", path: w.repo, foreman: false }]);

  await assert.rejects(w.start(), new RegExp(`held by pid ${process.pid}`));
  await daemon.stop();
  await (await w.start()).stop();
});

test("bin/sf reports with no environment at all, into the daemon's state directory", async (t) => {
  const w = world(t);
  w.configure(randomPort());
  const daemon = await w.start();
  t.after(() => daemon.stop());
  const sf = join(w.env.SF_STATE_DIR, "bin/sf");
  assert.equal(statSync(sf).mode & 0o777, 0o700);
  assert.ok(readFileSync(sf, "utf8").includes("export SF_CONFIG_DIR="));

  const run = join(w.env.SF_STATE_DIR, "items/sf-1/runs/plan-1");
  mkdirSync(run, { recursive: true });
  writeFileSync(join(run, "outcomes.json"), '["done"]');
  execFileSync(sf, ["report", "sf-1/plan/1", "--outcome", "done"], { env: { PATH: "" }, cwd: "/", input: "Done." });
  assert.equal(JSON.parse(readFileSync(join(run, "result.json"), "utf8")).text, "Done.");
});

test("refuses a state directory with a space in its path", async (t) => {
  const w = world(t);
  const env = { ...w.env, SF_STATE_DIR: join(w.root, "my state") };
  await assert.rejects(startDaemon({ env, cli, hc: new FakeHc() }), /must not have a space/);
});
