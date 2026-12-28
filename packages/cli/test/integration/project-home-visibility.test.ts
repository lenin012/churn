// `churn roster` and the dashboard say when a checkout's own `.factory/` is ignored, and when a home cannot be used.
import { CHURN_CONFIG_DIR, churn, git, makeRepo, repo, root } from "../env.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { statePaths } from "@churn/journal";
import { readFloor } from "../../src/dashboard-data.ts";
import { createOrder, openDb } from "../../src/db.ts";

// A tree that no factory reader would accept.
makeRepo({ ".factory/factory.yaml": "not: [a factory\n" });

/** A checkout of its own with one commit of this file; returns that commit. */
function checkout(dir: string, file: string) {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), "x-churn: { account: personal }\n");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", ".");
  git(dir, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
    "commit", "-q", "-m", "first");
  return git(dir, "rev-parse", "HEAD");
}

const home = join(root, "home");
const commit = checkout(home, ".factory/factory.yaml");
const code = join(root, "code");
checkout(code, "README.md");

const entry = (path: string, at?: string) => `  - path: ${path}\n${at ? `    home: { path: ${at}, commit: "${commit}" }\n` : ""}`;
function register(entries: string, side = "", tree = root) {
  writeFileSync(
    join(CHURN_CONFIG_DIR!, "config.yaml"),
    `${side}accounts: { personal: {} }\ntrees: [{ path: ${tree}, accounts: [personal] }]\nfactories:\n${entries}`,
  );
}

/** The lines of each surface that name a checkout; a missing side has a line of its own on both. */
async function shown() {
  const roster = churn(["roster", "--json"]);
  assert.equal(roster.status, 0, roster.stderr);
  assert.deepEqual(JSON.parse(roster.stdout), { repos: [] });
  const named = (lines: string[]) => lines.filter((line) => line.startsWith(`${root}/`));
  const onRoster = named(roster.stderr.split("\n"));
  assert.deepEqual(named((await readFloor()).warnings), onRoster);
  return onRoster;
}

test("an ignored embedded factory gives one line that names the checkout and the home, without any work", async () => {
  register(entry(repo, home));
  assert.deepEqual(await shown(), [
    `${repo}: the .factory/ on main is ignored; the factory is read from the project home ${home}`,
  ]);
});

test("a home alone and an embedded factory alone give none", async () => {
  register(entry(code, home));
  assert.deepEqual(await shown(), []);
  register(entry(repo));
  assert.deepEqual(await shown(), []);
});

test("a missing home gives its own line, once also with a side", async () => {
  const gone = join(root, "gone");
  for (const side of ["", "side: personal\n"]) {
    register(entry(code, gone), side);
    const lines = await shown();
    assert.equal(lines.length, 1, lines.join("\n"));
    assert.ok(lines[0]!.startsWith(`${code}: The project home ${gone} is not the top of a Git checkout. `), lines[0]);
  }
});

test("a refused checkout gives only its refusal, and wt does not run in it", async () => {
  const refused = join(root, "refused");
  checkout(refused, ".factory/factory.yaml");
  const gitConfig = () => readFileSync(join(refused, ".git/config"), "utf8");
  const before = gitConfig();
  register(entry(refused, home), "side: personal\n", join(root, "elsewhere"));
  const lines = await shown();
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.match(lines[0]!, /outside every tree/);
  assert.equal(gitConfig(), before);
});

test("a ready patch whose home is missing leaves the roster and the dashboard readable", async () => {
  const gone = join(root, "gone");
  const db = openDb(statePaths(process.env, "t").db);
  const { orderId } = createOrder(db, {
    factory: "t", repo: code, slug: "adapted", title: "t", goal: "g", direct: true, definitionHash: "", homeCommit: commit,
    homePatch: true,
  });
  db.prepare("UPDATE orders SET state = 'merged' WHERE order_id = ?").run(orderId);
  db.prepare("UPDATE events SET settled_at = created_at WHERE order_id = ?").run(orderId);
  db.prepare("UPDATE home_patches SET patch_path = '/home.patch' WHERE order_id = ?").run(orderId);
  db.close();

  const row = () => {
    const roster = churn(["roster", "--json"]);
    assert.equal(roster.status, 0, roster.stderr);
    return { stderr: roster.stderr, order: JSON.parse(roster.stdout).repos[0].orders[0] };
  };
  register(entry(code, home));
  assert.equal(row().order.homePatch.patch, "/home.patch");

  register(entry(code, gone));
  const { stderr, order } = row();
  assert.equal(order.slug, "adapted");
  assert.equal(order.homePatch, undefined);
  const problem = `${code}: The project home ${gone} is not the top of a Git checkout. `;
  assert.ok(stderr.includes(problem), stderr);
  assert.ok((await readFloor()).warnings.some((line) => line.startsWith(problem)));
});

test("the floor needs the owner for a waiting home patch, once and for its own project", async (t) => {
  const state = process.env.CHURN_STATE_DIR;
  process.env.CHURN_STATE_DIR = join(root, "patch-state");
  t.after(() => (process.env.CHURN_STATE_DIR = state));

  const patched = join(root, "patched-home");
  const base = checkout(patched, ".factory/factory.yaml");
  const commitAll = () => {
    git(patched, "add", ".");
    git(patched, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
      "commit", "-q", "-m", "next");
    return git(patched, "rev-parse", "HEAD");
  };
  writeFileSync(join(patched, "added.txt"), "x\n");
  git(patched, "add", ".");
  const patch = join(root, "patched.patch");
  writeFileSync(patch, execFileSync("git", ["-C", patched, "diff", "--cached", "--binary", "--full-index"]));
  git(patched, "reset", "-q", "--hard", base);

  const db = openDb(statePaths(process.env, "t").db);
  const { orderId } = createOrder(db, {
    factory: "t", repo: code, slug: "patched", title: "t", goal: "g", direct: true, definitionHash: "", homeCommit: base,
    homePatch: true,
  });
  db.prepare("UPDATE orders SET state = 'merged' WHERE order_id = ?").run(orderId);
  db.prepare("UPDATE events SET settled_at = created_at WHERE order_id = ?").run(orderId);
  db.prepare("UPDATE home_patches SET patch_path = ? WHERE order_id = ?").run(patch, orderId);
  db.close();

  const approvedAt = (at: string, commit: string) =>
    register(`  - path: ${code}\n    home: { path: ${at}, commit: "${commit}" }\n${entry(repo)}`);
  const needs = async () => (await readFloor()).needs.filter((need) => need.ask === "Approve");

  approvedAt(patched, base);
  assert.deepEqual(await needs(), [{
    kind: "order", id: orderId, repo: code, project: "code", title: "t", ask: "Approve",
    reason: "Its patch of the project home is ready to review", command: `churn home approve '${code}'`,
  }]);

  git(patched, "apply", "--index", patch);
  commitAll();
  assert.deepEqual(await needs(), []);

  git(patched, "reset", "-q", "--hard", base);
  writeFileSync(join(patched, "notes.txt"), "x\n");
  approvedAt(patched, commitAll());
  assert.deepEqual(await needs(), []);

  const gone = join(root, "gone");
  approvedAt(gone, base);
  const floor = await readFloor();
  assert.deepEqual(floor.needs.filter((need) => need.ask === "Approve"), []);
  assert.ok(floor.warnings.some((line) => line.startsWith(`${code}: The project home ${gone} `)), floor.warnings.join("\n"));
});
