// `sf merge` and the foreman's merge tool, with stub workers in real hc terminals and the real pi against a fake model.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { finished, git, hc, makeRepo, repo, root, SF_STATE_DIR, sf, started, until } from "./env.ts";
import { type Call, fakeModel, withoutPi } from "./fake.ts";
import { foremanFactory } from "./foreman-factory.ts";

const files = foremanFactory();
// A test can make the check fail with a file `broken`, or move main while the check runs with a file `move`.
const move = join(root, "move");
const check = `if test -e ${move}; then rm ${move}; git -C ${repo} commit -q --allow-empty -m moved; fi; test ! -e broken`;
files[".factory/factory.yaml"] = files[".factory/factory.yaml"]!.replace(/fixed: \{ run: .*\}/, `fixed: { run: "${check}" }`);
makeRepo(files);
const model = await fakeModel(SF_STATE_DIR!, join(root, "h"));
const options = { timeout: 120_000 };
const withPi = { ...options, skip: withoutPi };

function sql(statement: string, ...values: string[]): any[] {
  const db = new DatabaseSync(join(SF_STATE_DIR!, "sf.sqlite"), { timeout: 5_000 });
  try {
    return db.prepare(statement).all(...values).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}
const order = (slug: string) => sql("SELECT state, reason, merged_commit FROM orders WHERE slug = ?", slug)[0];
const proofs = (slug: string, commit: string) =>
  sql("SELECT name, passed FROM proofs WHERE order_id = ? AND commit_sha = ?", `t/${slug}`, commit);
const running = (command: string, slug: string) => spawnSync("pgrep", ["-f", `main.ts ${command} t/${slug}$`]).status === 0;
const mergeLog = (slug: string) => readFileSync(join(SF_STATE_DIR!, "orders", slug, "merge.log"), "utf8");
const worktree = (slug: string) => `${repo}.sf-${slug}`;
const head = (ref: string) => git(repo, "rev-parse", ref);
const hasBranch = (slug: string) => git(repo, "branch", "--list", `sf/${slug}`) !== "";

function commitOnMain(file: string, text: string) {
  writeFileSync(join(repo, file), text);
  git(repo, "add", file);
  git(repo, "commit", "-q", "-m", `main: ${file}`);
}

/** Runs one stub worker to its end. It writes a file and commits it under the subject `add <file>`. */
async function task(slug: string, file: string, text = "yes") {
  const { terminal } = started("implementer", slug, `write ${file} ${text}\nsay Did it.\\nCOMMIT: add ${file}\\nOUTCOME: done`);
  await finished(terminal);
  await hc.rm(terminal);
}

function accepted(slug: string) {
  const result = sf(["merge", `t/${slug}`]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { order: `t/${slug}`, slug });
}

async function merge(slug: string) {
  accepted(slug);
  await until(() => !running("merge-run", slug), `the merge of ${slug}`);
}

function refused(slug: string, reason: RegExp) {
  const result = sf(["merge", `t/${slug}`]);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, reason);
  assert.equal(result.stderr.trim().split("\n").length, 1);
}

const rosterOrder = (slug: string) =>
  JSON.parse(sf(["roster", "--json"]).stdout).repos[0].orders.find((o: { slug: string }) => o.slug === slug);

test("a passed order lands as the branch's own commits, and the worktree and branch go", options, async () => {
  await task("clean", "clean-a");
  await task("clean", "clean-b");
  const tip = head("sf/clean");
  assert.deepEqual([rosterOrder("clean").mergeable, rosterOrder("clean").mergedCommit], [true, null]);
  await merge("clean");

  assert.deepEqual(order("clean"), { state: "merged", reason: null, merged_commit: tip }, mergeLog("clean"));
  assert.equal(head("main"), tip);
  assert.equal(git(repo, "log", "-2", "--format=%s", "main"), "add clean-b\nadd clean-a");
  assert.ok(!existsSync(worktree("clean")) && !hasBranch("clean"));
  // The proof of the second task's attempt stands, so nothing ran again.
  assert.doesNotMatch(mergeLog("clean"), /running fixed/);
  assert.deepEqual([rosterOrder("clean").mergeable, rosterOrder("clean").mergedCommit], [false, tip.slice(0, 7)]);
  refused("clean", /the work order is merged/);
});

test("a moved target is rebased onto, and the new head is proved and lands", options, async () => {
  await task("moved", "moved-a");
  const before = head("sf/moved");
  commitOnMain("elsewhere", "x\n");
  await merge("moved");

  const landed = head("main");
  assert.notEqual(landed, before);
  assert.deepEqual(order("moved"), { state: "merged", reason: null, merged_commit: landed }, mergeLog("moved"));
  assert.equal(git(repo, "log", "-2", "--format=%s", "main"), "add moved-a\nmain: elsewhere");
  assert.deepEqual(proofs("moved", landed), [{ name: "fixed", passed: 1 }]);
});

test("a target that moves while the checks run is rebased onto again", options, async () => {
  await task("again", "again-a");
  commitOnMain("sooner", "x\n");
  writeFileSync(move, "");
  await merge("again");

  assert.equal(order("again").state, "merged", mergeLog("again"));
  assert.equal(order("again").merged_commit, head("main"));
  assert.equal(git(repo, "log", "-3", "--format=%s", "main"), "add again-a\nmoved\nmain: sooner");
  assert.equal(mergeLog("again").match(/running fixed/g)!.length, 2);
});

test("a check that fails after the rebase blocks the order, and the target stays", options, async () => {
  await task("failing", "failing-a");
  commitOnMain("broken", "x\n");
  const main = head("main");
  await merge("failing");

  const tip = head("sf/failing");
  assert.equal(order("failing").state, "blocked");
  assert.equal(order("failing").reason, `merge: fixed failed on ${tip.slice(0, 7)}`);
  assert.equal(head("main"), main);
  assert.deepEqual(proofs("failing", tip), [{ name: "fixed", passed: 0 }]);
  refused("failing", /the work order is blocked/);
  git(repo, "rm", "-q", "broken");
  git(repo, "commit", "-q", "-m", "mended");
});

test("a rebase conflict blocks the order with the files", options, async () => {
  await task("conflict", "clash", "branch");
  commitOnMain("clash", "main\n");
  const [main, tip] = [head("main"), head("sf/conflict")];
  await merge("conflict");

  assert.deepEqual([order("conflict").state, order("conflict").reason], ["blocked", "merge: conflict with main in clash"]);
  assert.deepEqual([head("main"), head("sf/conflict")], [main, tip]);
  assert.ok(!existsSync(git(worktree("conflict"), "rev-parse", "--path-format=absolute", "--git-path", "rebase-merge")));
});

test("a worktree with uncommitted changes blocks the order", options, async () => {
  await task("dirty", "dirty-a");
  const main = head("main");
  writeFileSync(join(worktree("dirty"), "loose"), "x\n");
  await merge("dirty");

  assert.equal(order("dirty").reason, `merge: uncommitted changes in ${worktree("dirty")}`);
  assert.equal(head("main"), main);
});

test("sf merge refuses an order that is not ready", options, async () => {
  refused("absent", /no work order t\/absent/);
  const { terminal } = started("implementer", "busy", "sleep 30");
  refused("busy", /task 1 is running/);
  await hc.kill(terminal);
  await finished(terminal);
  assert.equal(sf(["reconcile"]).status, 0);
  refused("busy", /task 1 is failed/);
  sql("DELETE FROM attempts WHERE order_id = 't/busy'");
  sql("DELETE FROM events WHERE order_id = 't/busy'");
  sql("DELETE FROM tasks WHERE order_id = 't/busy'");
  refused("busy", /the work order has no task/);
});

test("sf merge finishes the removal for an order already marked merged", options, async () => {
  await task("half", "half-a");
  git(repo, "merge", "-q", "--ff-only", "sf/half");
  sql("UPDATE orders SET state = 'merged', merged_commit = ? WHERE slug = 'half'", head("main"));
  await merge("half");

  assert.ok(!existsSync(worktree("half")) && !hasBranch("half"), mergeLog("half"));
});

test("sf merge killed after the fast-forward ends merged when run again", options, async () => {
  await task("killed", "killed-a");
  const tip = head("sf/killed");
  // git runs this as main takes its new commit, and only that once. pkill would skip the merge, its own ancestor.
  const hook = join(repo, ".git/hooks/reference-transaction");
  writeFileSync(
    hook,
    `#!/bin/sh\n[ "$1" = committed ] && grep -q ' refs/heads/main$' || exit 0\nrm "$0"\nps -ax -o pid=,command= | awk '/main.ts merge-run t\\/killed$/ { print $1 }' | xargs kill -9\n`,
  );
  chmodSync(hook, 0o700);
  await merge("killed");
  rmSync(hook, { force: true });
  await until(() => spawnSync("pgrep", ["-f", `${worktree("killed")} step push`]).status !== 0, "wt to end");
  assert.equal(head("main"), tip);
  assert.equal(order("killed").state, "open");
  assert.ok(existsSync(worktree("killed")));
  // What wt may not have finished in the main checkout.
  git(repo, "reset", "-q", "--hard");

  await merge("killed");
  assert.deepEqual(order("killed"), { state: "merged", reason: null, merged_commit: tip }, mergeLog("killed"));
  assert.ok(!existsSync(worktree("killed")) && !hasBranch("killed"));
});

const brief = (file: string) => `Do it.\n\nstub:\nwrite ${file} yes\nsay Did it.\\nOUTCOME: done`;
const toolNames = (body: string): string[] => JSON.parse(body).tools.map((t: { function: { name: string } }) => t.function.name);

/** The model adds one task, and asks to merge when it has passed. */
function script(slug: string) {
  model.scripts[slug] = (prompt): Call[] =>
    prompt.includes("a new work order")
      ? [["add_task", { role: "implementer", brief: brief(`${slug}-a`) }], ["start_attempt", { task: 1 }]]
      : [["merge", {}]];
  const goal = join(root, `${slug}.goal`);
  writeFileSync(goal, "The goal.\n");
  model.bodies.length = 0;
  assert.equal(sf(["order", "--title", slug, "--goal-file", goal, "--direct"]).status, 0);
}

const idle = (slug: string) => !running("wake", slug) && !running("merge-run", slug);

test("with policy manual the foreman is given no merge tool", withPi, async () => {
  script("manual");
  await until(
    () => idle("manual") && sql("SELECT 1 FROM events WHERE order_id = 't/manual' AND settled_at IS NOT NULL").length === 2,
    "manual to settle",
  );

  for (const body of model.bodies) assert.deepEqual(toolNames(body).sort(), ["add_task", "block", "start_attempt"]);
  assert.equal(order("manual").state, "open");
  assert.ok(!existsSync(join(SF_STATE_DIR!, "orders/manual/merge.log")));
});

test("with policy auto an order goes from sf order to merged with no other command", withPi, async () => {
  const factory = join(repo, ".factory/factory.yaml");
  const manual = readFileSync(factory, "utf8");
  writeFileSync(factory, manual.replace("    target: main\n", "    target: main\n    policy: auto\n"));
  try {
    script("auto");
    await until(() => order("auto")?.state !== "open" && idle("auto"), "auto to merge");

    assert.equal(order("auto").state, "merged", mergeLog("auto"));
    assert.equal(order("auto").merged_commit, head("main"));
    assert.ok(toolNames(model.bodies[0]!).includes("merge"));
    assert.equal(mergeLog("auto").match(/merge t\/auto$/gm)!.length, 1);
    assert.ok(!existsSync(worktree("auto")));
  } finally {
    writeFileSync(factory, manual);
  }
});
