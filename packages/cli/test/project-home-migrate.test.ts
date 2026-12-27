// `churn home migrate`: the factory of a checkout moves into a home of its own. No agent runs.
import { CHURN_CONFIG_DIR, churn, git, makeRepo, repo, root, worker } from "./env.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, chmodSync, cpSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { commitSource, loadDefinition, loadUserConfig } from "@churn/definition";
import { statePaths } from "@churn/journal";
import { createOrder, openDb } from "../src/db.ts";
import { loadFactory } from "../src/start.ts";
import { foremanFactory } from "./foreman-factory.ts";

const hooks = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "true" }] }] } });
const fixture: Record<string, string> = {
  ...foremanFactory("  x-churn:\n    guidance: [docs/guide.md]\n"),
  ".factory/workers/implementer/worker.md": worker(
    "custom",
    "harness:\n  type: claude-code\n  model: opus\nhooks:\n  - path: hooks/gate\n",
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
