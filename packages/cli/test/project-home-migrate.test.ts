// `churn home migrate` and `relink`: the factory of a checkout moves into a home of its own, and both may move.
import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, cli, finished, git, hc, HOME, makeRepo, repo, root, TEST_LIMIT_MS, until,
  worker,
} from "./env.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync, chmodSync, cpSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { commitSource, loadDefinition, loadUserConfig } from "@churn/definition";
import { statePaths } from "@churn/journal";
import { createOrder, openDb } from "../src/db.ts";
import { loadFactory } from "../src/start.ts";
import { fakeModel, withoutPi } from "./fake.ts";
import { foremanFactory } from "./foreman-factory.ts";
import { orderState, waking } from "./wait-state.ts";

// The foreman of a woken order talks to this, and does nothing. Before the first test: during an await between two, the
// first could end the file, and `env.ts` would clean up.
await fakeModel(CHURN_STATE_DIR!, HOME!);

const hooks = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "true" }] }] } });
const fixture: Record<string, string> = {
  ...foremanFactory("  x-churn:\n    guidance: [docs/guide.md]\n"),
  ".factory/workers/implementer/worker.md": worker(
    "custom",
    "harness:\n  type: claude-code\n  model: opus\nhooks:\n  - { format: claude-code, path: hooks/gate }\n",
  ),
  "docs/guide.md": "Committed guidance.\n",
  "hooks/gate/hooks.json": hooks,
  "hooks/gate/run.sh": "#!/bin/sh\ntrue\n",
  "src/code.ts": "export {};\n",
};
makeRepo(fixture);
chmodSync(join(repo, "hooks/gate/run.sh"), 0o755);
git(repo, "commit", "-q", "-am", "executable");

const config = () => readFileSync(join(CHURN_CONFIG_DIR!, "config.yaml"), "utf8");
const initial = config();
const home = join(CHURN_CONFIG_DIR!, "homes/t");
const migrate = (args: string[] = ["--yes"]) => churn(["home", "migrate", repo, ...args]);

function refused(expected: RegExp, args?: string[]) {
  const before = config();
  const result = migrate(args);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, expected);
  assert.equal(config(), before);
}

async function hashAt(dir: string) {
  const loaded = await loadDefinition(commitSource(dir, git(dir, "rev-parse", "HEAD")));
  assert.ok(loaded.ok, JSON.stringify(loaded.problems));
  return loaded.hash;
}

test("an unfinished order, a duplicate id, and a taken path are refused", () => {
  const db = openDb(statePaths(process.env, "t").db);
  try {
    const { orderId } = createOrder(db, {
      factory: "t", repo, slug: "unfinished", title: "t", goal: "g", direct: true, definitionHash: "",
    });
    refused(/work order t\/unfinished is open/);
    db.prepare("UPDATE orders SET state = 'blocked' WHERE order_id = ?").run(orderId);
    refused(/work order t\/unfinished is blocked/);
    db.prepare("UPDATE orders SET state = 'cancelled' WHERE order_id = ?").run(orderId);
  } finally {
    db.close();
  }

  const other = join(root, "other");
  cpSync(repo, other, { recursive: true });
  writeFileSync(join(CHURN_CONFIG_DIR!, "config.yaml"),
    `accounts: { personal: {} }\nfactories: [{ path: ${other} }]\ntrees: [{ path: ${root}, accounts: [personal] }]\n`);
  refused(/"t" is already used by/);
  writeFileSync(join(CHURN_CONFIG_DIR!, "config.yaml"), initial);

  mkdirSync(join(root, "full"));
  writeFileSync(join(root, "full/file"), "x");
  refused(/not an empty directory/, ["--yes", "--home", join(root, "full")]);
  refused(/lie inside one another/, ["--yes", "--home", join(repo, "home")]);
  refused(/inside another Git repository\. Give another with --home/, ["--yes", "--home", join(other, "home")]);
  // Declined, with no answer on the input.
  const declined = migrate([]);
  assert.equal(declined.status, 0, declined.stderr);
  assert.match(declined.stdout, /Nothing was changed/);
  assert.ok(!existsSync(home));
});

test("the home holds the committed factory, and the code stays as it was", async () => {
  const committed = await hashAt(repo);
  writeFileSync(join(repo, "docs/guide.md"), "Uncommitted guidance.\n");
  writeFileSync(join(repo, ".factory/factory.yaml"), "not: [a factory\n");
  writeFileSync(join(repo, ".factory/untracked"), "x\n");
  const state = () => [git(repo, "log", "--all", "--format=%H"), git(repo, "ls-files", "-s"), git(repo, "status", "--porcelain")];
  const before = state();

  const result = migrate();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /old \.factory\/ stays/);
  assert.deepEqual(state(), before);

  const tracked = git(home, "ls-files").split("\n");
  assert.deepEqual(tracked, Object.keys(fixture).filter((path) => path !== "src/code.ts").sort());
  assert.equal(readFileSync(join(home, "docs/guide.md"), "utf8"), "Committed guidance.\n");
  assert.ok(statSync(join(home, "hooks/gate/run.sh")).mode & 0o100);
  assert.equal(git(home, "rev-list", "--count", "HEAD"), "1");
  assert.equal(await hashAt(home), committed);
  const commit = git(home, "rev-parse", "HEAD");
  assert.equal(git(home, "rev-parse", `refs/churn/approved/${commit}`), commit);
  const [entry] = (await loadUserConfig(CHURN_CONFIG_DIR!)).factories.filter((factory) => factory.home);
  assert.deepEqual(entry, { path: repo, home: { path: home, commit } });

  // Also a malformed tree in the code that is committed, or a valid one that says otherwise.
  for (const text of ["not: [a factory\n", fixture[".factory/factory.yaml"]!.replace("name: test", "name: other")]) {
    mkdirSync(dirname(join(repo, ".factory/factory.yaml")), { recursive: true });
    writeFileSync(join(repo, ".factory/factory.yaml"), text);
    git(repo, "commit", "-q", "--allow-empty", "-am", "embedded");
    assert.equal((await loadFactory(repo)).hash, committed);
  }
  refused(/has a project home already/);
});

/** `churn` from outside any checkout, because the checkout moves. */
const run = (args: string[], cwd = root) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
const relink = (at: string, args: string[]) => run(["home", "relink", at, ...args, "--yes"]);

function relinkRefused(at: string, args: string[], expected: RegExp) {
  const before = config();
  const result = relink(at, args);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, expected);
  assert.equal(config(), before);
}

function relinked(at: string, args: string[]) {
  const result = relink(at, args);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /worktree repair/);
}

const approvedHome = async () => (await loadUserConfig(CHURN_CONFIG_DIR!)).factories[0]!.home!;
const orders = () => {
  const db = openDb(statePaths(process.env, "t").db);
  try {
    return db.prepare("SELECT * FROM orders WHERE repo = ? ORDER BY rowid").all(repo).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
};

const movedHome = join(root, "moved-home");
const moved = join(root, "moved");

test("a moved home is refused until the relink, which needs every pinned commit", async () => {
  const { commit } = await approvedHome();
  const { hash } = await loadFactory(repo);
  renameSync(home, movedHome);
  await assert.rejects(loadFactory(repo), /churn home relink .* --home .*claude.*worktree repair/);

  const db = openDb(statePaths(process.env, "t").db);
  try {
    const { orderId } = createOrder(db, {
      factory: "t", repo, slug: "pinned", title: "t", goal: "g", direct: true, definitionHash: "",
    });
    db.prepare("UPDATE orders SET home_commit = ? WHERE order_id = ?").run("0".repeat(40), orderId);
    relinkRefused(repo, ["--home", movedHome], /has no commit 0{40}/);
    db.prepare("UPDATE orders SET state = 'cancelled' WHERE order_id = ?").run(orderId);
  } finally {
    db.close();
  }

  git(movedHome, "update-ref", "-d", `refs/churn/approved/${commit}`);
  relinked(repo, ["--home", movedHome]);
  assert.deepEqual(await approvedHome(), { path: movedHome, commit });
  assert.equal(git(movedHome, "rev-parse", `refs/churn/approved/${commit}`), commit);
  assert.equal((await loadFactory(repo)).hash, hash);
});

test("a moved checkout is refused until the relink, and a clone is not a move", { skip: withoutPi, timeout: TEST_LIMIT_MS }, async () => {
  const { hash } = await loadFactory(repo);
  const clone = join(root, "clone");
  cpSync(repo, clone, { recursive: true });
  relinkRefused(clone, ["--from", repo], /is still there/);

  const before = orders();
  renameSync(repo, moved);
  await assert.rejects(loadFactory(moved), /churn home relink .* --from .*claude.*worktree repair/);
  await assert.rejects(loadFactory(repo), /is gone.*churn home relink/);

  // With a side, the trees admit the new path or refuse it.
  const unmoved = config();
  writeFileSync(join(CHURN_CONFIG_DIR!, "config.yaml"),
    `side: personal\naccounts: { personal: {} }\nfactories: [{ path: ${repo}, home: { path: ${movedHome}, ` +
    `commit: "${(await approvedHome()).commit}" } }]\ntrees: [{ path: ${repo}, accounts: [personal] }]\n`);
  relinkRefused(moved, ["--from", repo], /tree/i);
  writeFileSync(join(CHURN_CONFIG_DIR!, "config.yaml"), unmoved);

  relinked(moved, ["--from", repo]);
  assert.equal((await loadFactory(moved)).hash, hash);
  assert.deepEqual(orders(), before);

  const brief = join(root, "after.md");
  writeFileSync(brief, "# Work\n\nstub:\nsay Done.\\nOUTCOME: done\n");
  const started = run(["start", "planner", "--brief", brief, "--order", "after"], moved);
  assert.equal(started.status, 0, started.stderr);
  const { terminal } = JSON.parse(started.stdout);
  await finished(terminal);
  await hc.rm(terminal);
  await until(() => orderState("t/after") === "blocked" && !waking("t/after"), "the wake to end");

  // Unfinished work holds the checkout where it is.
  const again = join(root, "again");
  renameSync(moved, again);
  relinkRefused(again, ["--from", moved], /is unfinished\. Move the checkout back/);
});
