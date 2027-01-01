// An installation with a selected release runs that release's code, whichever checkout `churn` is called from.
import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, cli, configure, finished, hc, HOME, json, makeRepo, PROJECT_STATE_DIR, repo,
  root, started, TEST_LIMIT_MS, until,
} from "../env.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { type Binding, fingerprint } from "../../assets/owner-console/binding.ts";
import { mainOf } from "../../src/release-state.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { churnTree, mark, pin, ran, select } from "../release-env.ts";

const checked = join(root, "checked");
const files = foremanFactory();
makeRepo({
  ...files,
  ".factory/factory.yaml": files[".factory/factory.yaml"]!.replace(/run: "test -e fixed.*" }/, `run: "pwd -P > ${checked}" }`),
});
configure(`factories:\n  - {path: ${repo}}\n`);

const help = (main: string, state: string) =>
  spawnSync(process.execPath, [main, "--help"], {
    cwd: repo, env: { ...process.env, CHURN_STATE_DIR: state }, encoding: "utf8",
  });

function shows(main: string, state: string, marker: string) {
  const result = help(main, state);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.split("\n")[0], `usage: ${marker}`);
}

test("a selected release runs from every checkout, also after its source advances", { timeout: TEST_LIMIT_MS }, async () => {
  const state = join(root, "routing");
  const source = churnTree(join(root, "source"), "SOURCE");
  const second = churnTree(join(root, "second"), "SECOND");
  shows(mainOf(source), state, "SOURCE");
  shows(mainOf(second), state, "SECOND");

  await pin(state, "r1", "RELEASE");
  shows(mainOf(source), state, "RELEASE");
  shows(mainOf(second), state, "RELEASE");
  mark(source, "ADVANCED");
  shows(mainOf(source), state, "RELEASE");
  shows(cli, state, "RELEASE");
});

test("the folder, the arguments and the environment reach the release", { timeout: TEST_LIMIT_MS }, async () => {
  const state = join(root, "kept");
  const release = await pin(state, "r1", "RELEASE");
  const cwd = join(root, "somewhere");
  mkdirSync(cwd);
  const env = { CHURN_STATE_DIR: state, CHURN_CONFIG_DIR, HC_SESSION: process.env.HC_SESSION!, CHURN_EXTRA: "a b" };
  const result = spawnSync(process.execPath, [cli, "outbox", "--json", "--after", "7"], {
    cwd, env: { ...process.env, ...env }, encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  const last = ran(release).at(-1)!;
  assert.deepEqual(last.argv, ["outbox", "--json", "--after", "7"]);
  assert.equal(last.cwd, cwd);
  for (const [name, value] of Object.entries(env)) assert.equal(last.env[name], value, name);
});

test("start, the driver, the console, a wake and an attempt run the release", { timeout: TEST_LIMIT_MS }, async () => {
  const release = await pin(CHURN_STATE_DIR!, "r1", "RELEASE");
  const shim = join(CHURN_STATE_DIR!, "bin", "churn");
  const namesRelease = () => {
    assert.ok(readFileSync(shim, "utf8").includes(`'${mainOf(release)}'`));
    rmSync(shim);
  };
  const runs = (command: string) => ran(release).filter(({ argv }) => argv[0] === command).length;

  const { terminal, runDir } = started("implementer", "x", "write fixed x\nsay Did it.\\nCOMMIT: fix: add the fixed marker\\nOUTCOME: done");
  await finished(terminal);
  assert.equal(runs("attempt"), 1);
  assert.equal(readFileSync(checked, "utf8").trim(), realpathSync(json(runDir, "attempt.json").worktree));
  namesRelease();

  // Held, so that the wake asks no foreman.
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { readOnly: true, timeout: 5_000 });
  const orderId = String(db.prepare("SELECT order_id FROM orders WHERE slug = 'x'").get()!.order_id);
  db.close();
  const held = churn(["hold", orderId]);
  assert.equal(held.status, 0, held.stderr);
  const before = runs("wake-run");
  await until(() => {
    const woken = churn(["wake", orderId]);
    assert.equal(woken.status, 0, woken.stderr);
    return JSON.parse(woken.stdout).started;
  }, "a wake to start");
  await until(() => runs("wake-run") > before, "the wake to run release code");

  const stubs = join(root, "stubs");
  mkdirSync(stubs);
  writeFileSync(join(stubs, "claude"), "#!/bin/sh\n");
  chmodSync(join(stubs, "claude"), 0o755);
  rmSync(shim, { force: true });
  const driven = churn(["driver", repo], { PATH: `${stubs}${delimiter}${process.env.PATH}` });
  assert.equal(driven.status, 0, driven.stderr);
  namesRelease();

  const standIn = join(stubs, "pi");
  writeFileSync(standIn, "#!/bin/sh\n");
  chmodSync(standIn, 0o755);
  const { address } = await hc.run({
    name: "console",
    cwd: repo,
    labels: {},
    command: { argv: [process.execPath, cli, "console"] },
    env: {
      HOME: HOME!, PATH: process.env.PATH!, CHURN_STATE_DIR: CHURN_STATE_DIR!, CHURN_CONFIG_DIR: CHURN_CONFIG_DIR!,
      HC_SESSION: process.env.HC_SESSION!, CHURN_PI: standIn, TERM: "xterm-256color",
    },
  });
  assert.equal((await finished(address)).exit_code, 0, await hc.read(address, 50));
  namesRelease();
});

test("a missing release stops a command, which creates no database", { timeout: TEST_LIMIT_MS }, async () => {
  const state = join(root, "missing");
  const release = await pin(state, "r1", "RELEASE");
  rmSync(release, { recursive: true });
  const result = churn(["outbox", "--json"], { CHURN_STATE_DIR: state });
  assert.equal(result.status, 1, result.stdout);
  assert.ok(result.stderr.includes(release), result.stderr);
  assert.match(result.stderr, /commit-of-r1/);
  assert.ok(!existsSync(join(state, "churn.sqlite")));
});

test("a changed selection changes the console fingerprint", async () => {
  const state = join(root, "bound");
  const binding: Omit<Binding, "fingerprint"> = {
    repo, factory: "t", account: "personal", side: null, route: { kind: "none", reason: "none" },
    config: CHURN_CONFIG_DIR!, state, churn: join(state, "churn"), sessions: join(state, "sessions"),
    snapshot: join(state, "snapshot"),
  };
  const unpinned = fingerprint(binding);
  await select(state, "r1");
  const first = fingerprint(binding);
  assert.notEqual(first, unpinned);
  await select(state, "r2");
  assert.notEqual(fingerprint(binding), first);
});
