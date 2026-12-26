// `sf merge` and the foreman's merge tool, with stub workers in real hc terminals and the real pi against a fake model.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { wtDriver } from "@sf/wt";
import { lock, openDb, setMerged } from "../src/db.ts";
import { protectedChanges } from "../src/merge.ts";
import { cli, finished, git,hc, makeRepo, PROJECT_STATE_DIR, repo, root, SF_STATE_DIR, sf, started, until } from "./env.ts";
import { type Call, fakeModel, withoutPi } from "./fake.ts";
import { foremanFactory } from "./foreman-factory.ts";

const files = foremanFactory();
// A test can make the check fail with a file `broken`, move main while the check runs with a file `move`, make the
// check slow with a file `slow`, or keep it running with a file `hold`.
const slow = join(root, "slow");
const move = join(root, "move");
const hold = join(root, "hold");
const check = `if test -e ${move}; then rm ${move}; git -C ${repo} commit -q --allow-empty -m moved; fi; if test -e ${slow}; then sleep 2; fi; while test -e ${hold}; do sleep 0.1; done; test ! -e broken || { echo BROKEN-FILE; exit 1; }`;
files[".factory/factory.yaml"] = files[".factory/factory.yaml"]!.replace(/fixed: \{ run: .*\}/, `fixed: { run: "${check}" }`);
makeRepo(files);
const model = await fakeModel(SF_STATE_DIR!, join(root, "h"));
const options = { timeout: 120_000 };
const withPi = { ...options, skip: withoutPi };

function sql(statement: string, ...values: string[]): any[] {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "sf.sqlite"), { timeout: 5_000 });
  try {
    return db.prepare(statement).all(...values).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}
const order = (slug: string) => sql("SELECT state, reason, merged_commit FROM orders WHERE slug = ?", slug)[0];
const proofs = (slug: string, commit: string) =>
  sql("SELECT name, passed FROM proofs WHERE order_id = ? AND commit_sha = ?", `t/${slug}`, commit);
const running = (command: string, slug: string) => spawnSync("pgrep", ["-f", `main.ts ${command} (--foreman )?t/${slug}$`]).status === 0;
const mergeLog = (slug: string) => readFileSync(join(PROJECT_STATE_DIR, "orders", slug, "merge.log"), "utf8");
const worktree = (slug: string) => `${repo}.sf-${slug}`;
const head = (ref: string) => git(repo, "rev-parse", ref);
const hasBranch = (slug: string) => git(repo, "branch", "--list", `sf/${slug}`) !== "";

function commitOnMain(file: string, text: string) {
  writeFileSync(join(repo, file), text);
  git(repo, "add", file);
  git(repo, "commit", "-q", "-m", `main: ${file}`);
}

/** Runs one stub worker to its end. It writes a file and commits it under the subject `add <file>`. */
async function task(slug: string, file: string, text = "yes", role = "implementer", then = "") {
  const { terminal } = started(role, slug, `write ${file} ${text}\n${then}say Did it.\\nCOMMIT: add ${file}\\nOUTCOME: done`);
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

test("a branch whose head is an unresolved conflict is not merged", options, async () => {
  await task("stuck", "stuck-a", "branch");
  commitOnMain("stuck-a", "main\n");
  await wtDriver.leaveConflict(worktree("stuck"), "main");
  const main = head("main");
  await merge("stuck");

  assert.deepEqual([order("stuck").state, order("stuck").reason], ["blocked", "merge: the branch holds an unresolved conflict"], mergeLog("stuck"));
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

const firstTask = (file: string): Call[] => [["add_task", { role: "implementer", brief: brief(file) }], ["start_attempt", { task: 1 }]];

/** The model adds one task, and asks to merge when it has passed. */
function script(slug: string) {
  model.scripts[slug] = (prompt): Call[] => (prompt.includes("a new work order") ? firstTask(`${slug}-a`) : [["merge", {}]]);
  handIn(slug);
}

function handIn(slug: string) {
  const goal = join(root, `${slug}.goal`);
  writeFileSync(goal, "The goal.\n");
  model.bodies.length = 0;
  assert.equal(sf(["order", "--title", slug, "--goal-file", goal, "--direct"]).status, 0);
}

const idle = (slug: string) => !running("wake-run", slug) && !running("merge-run", slug);

test("with policy manual the foreman is given no merge tool", withPi, async () => {
  script("manual");
  await until(
    () => idle("manual") && sql("SELECT 1 FROM events WHERE order_id = 't/manual' AND settled_at IS NOT NULL").length === 2,
    "manual to settle",
  );

  for (const body of model.bodies) assert.deepEqual(toolNames(body).sort(), ["add_task", "block", "start_attempt"]);
  assert.equal(order("manual").state, "open");
  assert.ok(!existsSync(join(PROJECT_STATE_DIR, "orders/manual/merge.log")));
  assert.equal(rosterOrder("manual").merge, null);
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
    assert.equal(mergeLog("auto").match(/merge t\/auto after waiting \d+ s, asked by the foreman$/gm)!.length, 1);
    assert.ok(!existsSync(worktree("auto")));
  } finally {
    writeFileSync(factory, manual);
  }
});

test("two orders of one repository merged at once both land, one after the other", options, async () => {
  await task("first", "first-a");
  await task("second", "second-a");
  commitOnMain("before-both", "x\n");
  writeFileSync(slow, "");
  try {
    accepted("first");
    accepted("second");
    await until(() => !running("merge-run", "first") && !running("merge-run", "second"), "both merges");
  } finally {
    rmSync(slow);
  }

  const slugs = ["first", "second"];
  for (const slug of slugs) assert.equal(order(slug).state, "merged", mergeLog(slug));
  for (const slug of slugs) assert.match(mergeLog(slug), new RegExp(` merge t/${slug} after waiting \\d+ s, asked by the owner$`, "m"));
  const time = (slug: string, line: RegExp) => mergeLog(slug).split("\n").find((l) => line.test(l))!.split(" ")[0]!;
  const [early, late] = slugs.sort((a, b) => time(a, / merged /).localeCompare(time(b, / merged /)));
  assert.ok(time(late!, / waiting for the merges of /) < time(early!, / merged /), mergeLog(late!));
  assert.ok(time(late!, / merge t\//) >= time(early!, / merged /), mergeLog(late!));
  assert.equal(order(late!).merged_commit, head("main"));
});

test("protectedChanges finds changed, deleted, and nested files", async () => {
  const dir = join(root, "guarded");
  mkdirSync(dir);
  const write = (name: string, text: string) => {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  };
  const commit = () => {
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "x");
  };
  git(dir, "init", "-q", "-b", "main");
  for (const [name, value] of [["user.name", "test"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"]]) {
    git(dir, "config", name!, value!);
  }
  for (const name of ["AGENTS.md", "gone.pem", "package.json", "plain"]) write(name, "1\n");
  commit();
  git(dir, "checkout", "-q", "-b", "change");
  rmSync(join(dir, "gone.pem"));
  for (const name of ["AGENTS.md", "plain", ".factory/workers/x.md", "sub/AGENTS.md", "packages/a/tsconfig.json"]) write(name, "2\n");
  commit();

  const patterns = [".factory/**", "AGENTS.md", "**/package.json", "tsconfig*.json", "**/*.pem"];
  assert.deepEqual(await protectedChanges(dir, "main", patterns), [
    ".factory/workers/x.md", "AGENTS.md", "gone.pem", "packages/a/tsconfig.json", "sub/AGENTS.md",
  ]);
  assert.deepEqual(await protectedChanges(dir, "main", []), []);
});

test("the foreman's merge of a protected path blocks the order, and the owner's lands it", withPi, async () => {
  const factory = join(repo, ".factory/factory.yaml");
  const manual = readFileSync(factory, "utf8");
  const auto = manual.replace("    target: main\n", "    target: main\n    policy: auto\n");
  writeFileSync(factory, auto.replace("  id: t\n", '  id: t\n  protectedPaths: ["guard-*"]\n'));
  try {
    model.scripts.guard = (prompt): Call[] => (prompt.includes("a new work order") ? firstTask("guard-a") : [["merge", {}]]);
    const main = head("main");
    handIn("guard");
    await until(() => order("guard")?.state === "blocked" && idle("guard"), "guard to be blocked");
    assert.equal(order("guard").reason, "merge: changes protected paths guard-a; only the owner merges it", mergeLog("guard"));
    assert.equal(head("main"), main);
    assert.equal(rosterOrder("guard").mergeable, true);
    assert.equal(rosterOrder("guard").merge, null);

    await merge("guard");
    assert.equal(order("guard").state, "merged", mergeLog("guard"));
    assert.equal(order("guard").merged_commit, head("main"));
    const asked = mergeLog("guard").matchAll(/merge t\/guard after waiting \d+ s, asked by the (owner|foreman)$/gm);
    assert.deepEqual([...asked].map((match) => match[1]), ["foreman", "owner"]);
  } finally {
    writeFileSync(factory, manual);
  }
});

const mergeFailures = (slug: string) =>
  sql("SELECT payload FROM events WHERE order_id = ? AND kind = 'merge_failed' ORDER BY rowid", `t/${slug}`).map((e) =>
    JSON.parse(e.payload),
  );

/** An order of the foreman whose only task has passed, not merged because the policy is manual. */
async function passed(slug: string, onFailure: Call[] = []) {
  model.scripts[slug] = (prompt): Call[] => {
    if (prompt.includes("a new work order")) return firstTask(`${slug}-a`);
    return prompt.includes("Event: the merge failed") ? onFailure : [];
  };
  handIn(slug);
  await until(
    () => idle(slug) && sql("SELECT 1 FROM events WHERE order_id = ? AND settled_at IS NOT NULL", `t/${slug}`).length === 2,
    `${slug} to pass`,
  );
}

test("a check that fails the merge goes to the foreman, whose worker is told the log", withPi, async () => {
  await passed("told", [
    ["add_task", { role: "implementer", brief: "Mend it.\n\nstub:\nsleep 30" }],
    ["start_attempt", { task: 2 }],
  ]);
  commitOnMain("broken", "x\n");
  try {
    await merge("told");
    const attempt = () => sql("SELECT run_dir, terminal FROM attempts WHERE attempt_id = 'told/implementer/2'")[0];
    await until(() => attempt()?.terminal && idle("told"), "the second attempt");

    assert.equal(order("told").state, "open", mergeLog("told"));
    const [{ created_at }] = sql("SELECT created_at FROM events WHERE order_id = 't/told' AND kind = 'merge_failed'");
    assert.deepEqual(rosterOrder("told").mergeFailure, { cause: "check", at: created_at });
    assert.equal(new Date(created_at).toISOString(), created_at);
    const [failure] = mergeFailures("told");
    assert.deepEqual([failure.cause, failure.checks.map((c: { name: string }) => c.name)], ["check", ["fixed"]]);
    assert.match(model.prompts.told!.at(-1)!, /Event: the merge failed: the checks fixed failed/);
    const told = readFileSync(join(attempt().run_dir, "brief.md"), "utf8");
    assert.match(told, /## The merge failed the check `fixed` on the commit `[0-9a-f]{40}` rebased onto main \(full log: `[^`]+fixed\.log`\)\. From its log:\n[\s\S]*?\n~~~~\nBROKEN-FILE\n~~~~/);
    await hc.kill(attempt().terminal);
    await finished(attempt().terminal);
    await until(() => idle("told"), "told to settle");
  } finally {
    git(repo, "rm", "-q", "broken");
    git(repo, "commit", "-q", "-m", "mended again");
  }
});

test("a conflict goes to the foreman with the files, and a foreman that does nothing leaves the order blocked", withPi, async () => {
  await passed("torn");
  commitOnMain("torn-a", "main\n");
  await merge("torn");
  await until(() => order("torn").state === "blocked" && idle("torn"), "torn to be blocked");

  assert.deepEqual(mergeFailures("torn"), [{ cause: "conflict", files: ["torn-a"] }]);
  assert.equal(order("torn").reason, "foreman took no action: That is all.", mergeLog("torn"));
  assert.match(model.prompts.torn!.at(-1)!, /the merge failed: the branch conflicts with the target in torn-a\. Nothing was merged/);
  assert.equal(rosterOrder("torn").mergeFailure, null);
});

test("with policy auto a conflict goes back to a worker, and the order ends merged", withPi, async () => {
  commitOnMain("shared", "base\n");
  const factory = join(repo, ".factory/factory.yaml");
  const manual = readFileSync(factory, "utf8");
  writeFileSync(factory, manual.replace("    target: main\n", "    target: main\n    policy: auto\n"));
  const work = (n: number, text: string, subject: string): Call[] => [
    ["add_task", { role: "implementer", brief: `Do it.\n\nstub:\nwrite shared ${text}\nsay Did it.\\nCOMMIT: ${subject}\\nOUTCOME: done` }],
    ["start_attempt", { task: n }],
  ];
  let moved = "";
  // The roster once the fix attempt has ended, so after a later event than the failure.
  let fixed: any;
  try {
    model.scripts.knot = (prompt): Call[] => {
      if (prompt.includes("a new work order")) return work(1, "branch", "change shared");
      if (prompt.includes("Event: the merge failed")) return work(2, "both", "keep both changes");
      // The first worker has ended: the target changes the same line before the merge.
      if (!moved) {
        commitOnMain("shared", "main\n");
        moved = head("main");
      } else {
        fixed = rosterOrder("knot");
      }
      return [["merge", {}]];
    };
    handIn("knot");
    await until(() => mergeFailures("knot").length > 0, "the conflict");
    await until(() => order("knot").state !== "open" && idle("knot"), "knot to merge");
  } finally {
    writeFileSync(factory, manual);
  }

  assert.equal(order("knot").state, "merged", mergeLog("knot"));
  assert.deepEqual([fixed.state, fixed.mergeFailure.cause], ["open", "conflict"]);
  assert.equal(new Date(fixed.mergeFailure.at).toISOString(), fixed.mergeFailure.at);
  assert.equal(rosterOrder("knot").mergeFailure, null);
  assert.deepEqual(mergeFailures("knot"), [{ cause: "conflict", files: ["shared"] }]);
  const [{ run_dir }] = sql("SELECT run_dir FROM attempts WHERE attempt_id = 'knot/implementer/2'");
  assert.match(readFileSync(join(run_dir, "brief.md"), "utf8"), /## Resolve the conflict first[\s\S]*\n- shared\n/);
  assert.equal(order("knot").merged_commit, head("main"));
  assert.equal(head("main^"), moved);
  assert.match(git(repo, "log", "-1", "--format=%b", "main"), /^- change shared$/m);
  assert.equal(git(repo, "show", "main:shared"), "both");
});

/** Runs `run` under policy auto, with a factory changed by `change`. */
async function underAuto(change: (factory: string) => string, run: () => Promise<void>) {
  const factory = join(repo, ".factory/factory.yaml");
  const manual = readFileSync(factory, "utf8");
  writeFileSync(factory, change(manual.replace("    target: main\n", "    target: main\n    policy: auto\n")));
  try {
    await run();
  } finally {
    writeFileSync(factory, manual);
  }
}

// `extra` is a check that no stage names.
const withExtra = (factory: string) =>
  factory.replace(/ {4}fixed: .*\n/, '$&    extra: { run: "test ! -e rotten || { echo ROTTEN-FILE; exit 1; }", required: false }\n');
const withoutChecks = (factory: string) =>
  factory.replace(/ {2}checks:\n {4}fixed: .*\n/, "").replace("      x-sf: { checks: [fixed] }\n", "");

// The checks of a factory that opts into the full gate write here what ran, and on which commit.
const ledger = join(root, "ledger");
const failSuite = join(root, "fail-suite");
const note = (what: string) => `echo ${what} $(git rev-parse HEAD) >> ${ledger}`;
// A failed suite names its failure early, and then a later package passes with more lines than a tail holds.
const brokenSuite = `printf '✖ failing tests:\\n\\nearly-broken-test\\n'; seq 1 100 | sed 's/^/later package passed /'; echo BROKEN-SUITE`;
const suite = `${note("start")}; if test -e ${slow}; then sleep 2; fi; test ! -e ${failSuite}; code=$?; test $code = 0 || { ${brokenSuite}; }; ${note("end")}; exit $code`;
const fullChecks = `    setup: { run: ${JSON.stringify(note("setup"))}, workerDefault: false }
    fixed: { run: ${JSON.stringify(note("fixed"))} }
    suite: { run: ${JSON.stringify(suite)}, runFiles: { run: "ls", files: "full*" }, required: false }
`;
// The task names the checks in another order than the factory declares them.
const withFull = (factory: string) =>
  factory.replace(/ {4}fixed: .*\n/, () => fullChecks).replace("checks: [fixed] }", "checks: [suite, fixed, setup] }");

async function underFull(run: () => Promise<void>) {
  const factory = join(repo, ".factory/factory.yaml");
  const manual = readFileSync(factory, "utf8");
  writeFileSync(factory, withFull(manual));
  try {
    await run();
  } finally {
    writeFileSync(factory, manual);
    rmSync(failSuite, { force: true });
  }
}

const noted = () => (existsSync(ledger) ? readFileSync(ledger, "utf8").split("\n").filter(Boolean) : []);
/** What a merge that ran every check on `commit` writes. */
const everyCheck = (commit: string) => ["setup", "fixed", "start", "end"].map((what) => `${what} ${commit}`);
const ran = (slug: string) => [...mergeLog(slug).matchAll(/ running (\S+) on /g)].map((match) => match[1]);

/** The model adds one task of the planner, which names no check, and does `then` on each later event. */
function unchecked(slug: string, work: string, then: (prompt: string) => Call[] = () => [["merge", {}]]) {
  model.scripts[slug] = (prompt): Call[] =>
    prompt.includes("a new work order")
      ? [["add_task", { role: "planner", brief: work }], ["start_attempt", { task: 1 }]]
      : then(prompt);
  handIn(slug);
}

const ended = (slug: string) => until(() => order(slug).state !== "open" && idle(slug), `${slug} to end`);

test("an order whose tasks name no check is proved by every declared check", withPi, async () => {
  await underAuto(withExtra, async () => {
    unchecked("every", brief("every-a"));
    await ended("every");

    assert.equal(order("every").state, "merged", mergeLog("every"));
    assert.equal(order("every").merged_commit, head("main"));
    // The rows come back by name. The log shows the declared order.
    assert.deepEqual(proofs("every", head("main")), [{ name: "extra", passed: 1 }, { name: "fixed", passed: 1 }]);
    assert.match(mergeLog("every"), / running fixed on [\s\S]* running extra on /);
  });
});

test("a check that failed for an order is required of it from then on", withPi, async () => {
  let rotten = "";
  try {
    await underAuto(withExtra, async () => {
      unchecked("rot", brief("rot-a"), (prompt) => {
        if (prompt.includes("Event: the merge failed")) {
          return mergeFailures("rot").length > 1
            ? []
            : [["add_task", { role: "implementer", brief: brief("rot-b") }], ["start_attempt", { task: 2 }]];
        }
        if (!rotten) {
          commitOnMain("rotten", "x\n");
          rotten = head("main");
        }
        return [["merge", {}]];
      });
      await ended("rot");

      assert.equal(order("rot").state, "blocked", mergeLog("rot"));
      assert.equal(head("main"), rotten);
      const failed = mergeFailures("rot").map((f) => [f.cause, f.checks.map((c: { name: string }) => c.name)]);
      assert.deepEqual(failed, [["check", ["extra"]], ["check", ["extra"]]], mergeLog("rot"));
    });
  } finally {
    if (rotten) {
      git(repo, "rm", "-q", "rotten");
      git(repo, "commit", "-q", "-m", "mended after rot");
    }
  }
});

test("without a declared check, an unchecked order is left for the owner to merge", withPi, async () => {
  await underAuto(withoutChecks, async () => {
    const main = head("main");
    unchecked("bare", brief("bare-a"));
    await ended("bare");

    assert.equal(order("bare").state, "blocked", mergeLog("bare"));
    assert.match(order("bare").reason, /no check proved it/);
    assert.equal(head("main"), main);

    await merge("bare");
    assert.equal(order("bare").state, "merged", mergeLog("bare"));
    assert.equal(order("bare").merged_commit, head("main"));
  });
});

test("an order with nothing to land is merged without a check", withPi, async () => {
  for (const [slug, change] of [["void", withExtra], ["void-bare", withoutChecks], ["void-full", withFull]] as const) {
    await underAuto(change, async () => {
      let main = "";
      unchecked(slug, "Look.\n\nstub:\nsay Did it.\\nOUTCOME: done", () => {
        // The branch is then behind the target.
        commitOnMain(`before-${slug}`, "x\n");
        main = head("main");
        return [["merge", {}]];
      });
      await ended(slug);

      assert.equal(order(slug).state, "merged", mergeLog(slug));
      assert.equal(head("main"), main);
      assert.ok(!existsSync(worktree(slug)) && !hasBranch(slug), mergeLog(slug));
      assert.doesNotMatch(mergeLog(slug), / running \S+ on /);
    });
  }
});

/** Holds the lock that the merges of the repository wait in line on. */
function holdMerges() {
  const key = createHash("sha256").update(repo).digest("hex").slice(0, 16);
  return lock(join(PROJECT_STATE_DIR, "merge", `${key}.lock`));
}

const underWay = (slug: string) => rosterOrder(slug)?.merge;
const doing = (slug: string, what: string) =>
  until(() => underWay(slug)?.doing === what && underWay(slug), `the merge of ${slug} to be ${what}`);

/** Holds the merges until the function it returns is first called. */
function heldMerges() {
  let unlock: (() => void) | undefined = holdMerges();
  return () => {
    unlock?.();
    unlock = undefined;
  };
}

const waits = (slug: string) => mergeLog(slug).match(/waiting for the merges of /g)?.length ?? 0;

function underWayForForeman(slug: string) {
  const shown = rosterOrder(slug);
  assert.deepEqual([shown.merge.by, shown.mergeable], ["foreman", false]);
  refused(slug, /a merge is already under way/);
}

const mergeRow = (slug: string) => sql("SELECT pid, restarted FROM merges WHERE order_id = ?", `t/${slug}`)[0];
const mergePids = (slug: string) =>
  spawnSync("pgrep", ["-f", `main.ts merge-run (--foreman )?t/${slug}$`], { encoding: "utf8" })
    .stdout.split("\n").filter(Boolean).map(Number);

/** Kills the order's merge process. It does not read the roster, which would start the merge again. */
async function killMerge(slug: string) {
  process.kill(mergeRow(slug).pid, "SIGKILL");
  await until(() => !running("merge-run", slug), `the killed merge of ${slug} to end`);
}

function reconciled() {
  const result = sf(["reconcile"]);
  assert.equal(result.status, 0, result.stderr);
}

/** Waits for the n-th process of the order's merge to stand in line. */
const inLine = (slug: string, n: number) =>
  until(() => existsSync(join(PROJECT_STATE_DIR, "orders", slug, "merge.log")) && waits(slug) === n, `${slug} to wait in line`);

/** Kills the waiting merge twice. Each time, reconciles that run at once and one after start one new process. */
async function killTwice(slug: string) {
  const reconcile = () =>
    new Promise<void>((resolve, reject) => {
      execFile(process.execPath, [cli, "reconcile"], { cwd: repo }, (error, _, stderr) =>
        error ? reject(new Error(stderr)) : resolve(),
      );
    });
  const shown = rosterOrder(slug).merge;
  for (const n of [1, 2]) {
    await inLine(slug, n);
    const { pid } = mergeRow(slug);
    await killMerge(slug);
    await Promise.all([reconcile(), reconcile()]);
    await reconcile();
    const pids = mergePids(slug);
    assert.deepEqual(pids, [mergeRow(slug).pid]);
    assert.notEqual(pids[0], pid);
    assert.deepEqual(rosterOrder(slug).merge, shown);
  }
  await inLine(slug, 3);
}

/** Runs `run` under policy auto, with the repository's merges held until it calls the function it is given. */
async function heldAuto(run: (release: () => void) => Promise<void>) {
  const factory = join(repo, ".factory/factory.yaml");
  const manual = readFileSync(factory, "utf8");
  writeFileSync(factory, manual.replace("    target: main\n", "    target: main\n    policy: auto\n"));
  const release = heldMerges();
  try {
    await run(release);
  } finally {
    rmSync(hold, { force: true });
    release();
    writeFileSync(factory, manual);
  }
}

test("the roster shows a foreman's merge as waiting, then checking, until it ends", withPi, async () => {
  await heldAuto(async (release) => {
    script("shown");
    const waiting = await doing("shown", "waiting");
    assert.ok(Date.parse(waiting.askedAt));
    underWayForForeman("shown");
    // The rebased commit needs a check run of its own.
    commitOnMain("before-shown", "x\n");
    writeFileSync(hold, "");
    release();
    assert.deepEqual(await doing("shown", "checking"), { askedAt: waiting.askedAt, doing: "checking", by: "foreman" });
    underWayForForeman("shown");
    rmSync(hold);
    await until(() => order("shown").state === "merged" && idle("shown"), "shown to merge");
    assert.equal(underWay("shown"), null);
    assert.equal(rosterOrder("shown").unreadReply, false);
  });
});

test("a foreman's merge that failed is no longer on the roster", withPi, async () => {
  await heldAuto(async (release) => {
    model.scripts.sunk = (prompt): Call[] => {
      if (prompt.includes("a new work order")) return firstTask("sunk-a");
      return prompt.includes("Event: the merge failed") ? [] : [["merge", {}]];
    };
    handIn("sunk");
    await doing("sunk", "waiting");
    commitOnMain("broken", "x\n");
    try {
      release();
      await until(() => order("sunk").state === "blocked" && idle("sunk"), "sunk to be blocked");
      assert.equal(mergeFailures("sunk").length, 1, mergeLog("sunk"));
      assert.equal(underWay("sunk"), null);
    } finally {
      git(repo, "rm", "-q", "broken");
      git(repo, "commit", "-q", "-m", "mended after sunk");
    }
  });
});

test("a foreman's merge that was killed while it waited is started again", withPi, async () => {
  await heldAuto(async (release) => {
    script("slain");
    await doing("slain", "waiting");
    await until(() => !running("wake-run", "slain"), "the wake of slain");
    await killTwice("slain");
    release();
    await until(() => order("slain").state === "merged" && idle("slain"), "slain to merge");
    assert.match(mergeLog("slain"), / merge t\/slain after waiting \d+ s, asked by the foreman$/m);
    assert.equal(waits("slain"), 3, mergeLog("slain"));
  });
});

test("a foreman's merge that is started again still may not change a protected path", withPi, async () => {
  const factory = join(repo, ".factory/factory.yaml");
  const manual = readFileSync(factory, "utf8");
  writeFileSync(factory, manual.replace("  id: t\n", '  id: t\n  protectedPaths: ["guard-*"]\n'));
  try {
    await heldAuto(async (release) => {
      script("guard-back");
      await doing("guard-back", "waiting");
      await until(() => !running("wake-run", "guard-back"), "the wake of guard-back");
      await inLine("guard-back", 1);
      await killMerge("guard-back");
      reconciled();
      release();
      await until(() => order("guard-back").state === "blocked" && idle("guard-back"), "guard-back to be blocked");
      assert.equal(
        order("guard-back").reason,
        "merge: changes protected paths guard-back-a; only the owner merges it",
        mergeLog("guard-back"),
      );
    });
  } finally {
    writeFileSync(factory, manual);
  }
});

test("the owner's merge is on the roster as the owner's, and a second one is refused", options, async () => {
  await task("mine", "mine-a");
  const release = heldMerges();
  try {
    accepted("mine");
    const waiting = rosterOrder("mine");
    assert.deepEqual([waiting.merge.doing, waiting.merge.by], ["waiting", "owner"]);
    assert.equal(waiting.mergeable, false);
    refused("mine", /a merge is already under way/);
    // The rebased commit needs a check run of its own.
    commitOnMain("before-mine", "x\n");
    writeFileSync(hold, "");
    release();
    const log = join(PROJECT_STATE_DIR, "orders/mine/merge.log");
    await until(() => existsSync(log) && mergeLog("mine").includes("running fixed"), "the check of mine");
    const checking = rosterOrder("mine");
    assert.deepEqual(checking.merge, { askedAt: waiting.merge.askedAt, doing: "checking", by: "owner" });
    assert.equal(checking.mergeable, false);
    refused("mine", /a merge is already under way/);
  } finally {
    rmSync(hold, { force: true });
    release();
  }
  await until(() => !running("merge-run", "mine"), "the merge of mine");
  assert.equal(order("mine").state, "merged", mergeLog("mine"));
  assert.equal(rosterOrder("mine").merge, null);
  assert.equal(waits("mine"), 1, mergeLog("mine"));
});

test("an owner's merge that was killed while it waited is started again", options, async () => {
  await task("felled", "felled-a");
  const release = heldMerges();
  try {
    accepted("felled");
    await killTwice("felled");
    release();
    await until(() => !running("merge-run", "felled"), "the merge of felled");
    assert.equal(order("felled").state, "merged", mergeLog("felled"));
    assert.match(mergeLog("felled"), / merge t\/felled after waiting \d+ s, asked by the owner$/m);
    assert.equal(waits("felled"), 3, mergeLog("felled"));
  } finally {
    release();
  }
});

test("a killed merge whose pid another process has got is started again", options, async () => {
  await task("reused", "reused-a");
  const release = heldMerges();
  try {
    accepted("reused");
    await inLine("reused", 1);
    await killMerge("reused");
    sql("UPDATE merges SET pid = ? WHERE order_id = 't/reused'", String(process.pid));
    reconciled();
    release();
    await until(() => !running("merge-run", "reused"), "the merge of reused");
    assert.equal(order("reused").state, "merged", mergeLog("reused"));
  } finally {
    release();
  }
});

test("a merge that dies during its checks is started once more, and then blocks the order", options, async () => {
  const slug = "doomed";
  await task(slug, "doomed-a");
  commitOnMain("before-doomed", "x\n");
  const log = join(PROJECT_STATE_DIR, "orders", slug, "merge.log");
  const checking = (n: number) =>
    until(() => existsSync(log) && mergeLog(slug).match(/running fixed/g)?.length === n, `check ${n} of ${slug}`);
  writeFileSync(hold, "");
  try {
    accepted(slug);
    await checking(1);
    await killMerge(slug);
    reconciled();
    await checking(2);
    await killMerge(slug);
    reconciled();
    const reason = "merge: the merge process died, and so did the one started in its place";
    assert.deepEqual([order(slug).state, order(slug).reason], ["blocked", reason]);
    reconciled();
    assert.deepEqual([mergeRow(slug), mergePids(slug)], [undefined, []]);

    accepted(slug);
    await checking(3);
    await killMerge(slug);
    reconciled();
    await checking(4);
    assert.equal(mergeRow(slug).restarted, 1);
  } finally {
    rmSync(hold, { force: true });
  }
  await until(() => !running("merge-run", slug), `the merge of ${slug}`);
  assert.equal(order(slug).state, "merged", mergeLog(slug));
});

test("a killed merge of a merged order is started once more to remove the branch", options, async () => {
  for (const [slug, again] of [["buried", true], ["entombed", false]] as const) {
    await task(slug, `${slug}-a`);
    git(repo, "merge", "-q", "--ff-only", `sf/${slug}`);
    sql("UPDATE orders SET state = 'merged', merged_commit = ? WHERE slug = ?", head("main"), slug);
    const release = heldMerges();
    try {
      accepted(slug);
      await inLine(slug, 1);
      // Marking the order merged gives its merge a new restart.
      sql("UPDATE merges SET restarted = 1 WHERE order_id = ?", `t/${slug}`);
      const db = openDb(join(PROJECT_STATE_DIR, "sf.sqlite"));
      setMerged(db, `t/${slug}`, head("main"));
      db.close();
      assert.equal(mergeRow(slug).restarted, 0);
      await killMerge(slug);
      if (!again) sql("UPDATE merges SET restarted = 1 WHERE order_id = ?", `t/${slug}`);
      reconciled();
      if (!again) assert.deepEqual([mergeRow(slug), mergePids(slug)], [undefined, []]);
    } finally {
      release();
    }
    await until(() => !running("merge-run", slug), `the merge of ${slug}`);
    assert.equal(order(slug).state, "merged", mergeLog(slug));
    assert.deepEqual([existsSync(worktree(slug)), hasBranch(slug)], [!again, !again], mergeLog(slug));
  }
});

test("of two sf merge at once for one order, only one is accepted", options, async () => {
  await task("twice", "twice-a");
  const ask = () =>
    new Promise<{ status: unknown; stderr: string }>((resolve) => {
      execFile(process.execPath, [cli, "merge", "t/twice"], { cwd: repo }, (error, _, stderr) =>
        resolve({ status: error ? error.code : 0, stderr }),
      );
    });
  const release = heldMerges();
  try {
    const results = await Promise.all([ask(), ask()]);
    assert.deepEqual(results.map((r) => r.status).sort(), [0, 1], results.map((r) => r.stderr).join(""));
    assert.match(results.find((r) => r.status === 1)!.stderr, /a merge is already under way/);
  } finally {
    release();
  }
  await until(() => !running("merge-run", "twice"), "the merge of twice");
  assert.equal(order("twice").state, "merged", mergeLog("twice"));
  assert.equal(waits("twice"), 1, mergeLog("twice"));
});

test("the foreman is refused a merge during the owner's merge", withPi, async () => {
  await passed("crossed");
  await heldAuto(async (release) => {
    accepted("crossed");
    model.scripts.crossed = (): Call[] => [["merge", {}]];
    const text = join(root, "crossed.say");
    writeFileSync(text, "Merge it.\n");
    const said = sf(["say", "t/crossed", "--text-file", text]);
    assert.equal(said.status, 0, said.stderr);
    // The merge only waits in line.
    assert.equal(said.stderr, "");
    const decision = () =>
      sql("SELECT d.result FROM decisions d JOIN events e USING (event_id) WHERE e.order_id = 't/crossed' AND d.tool = 'merge'")[0];
    await until(() => decision() && !running("wake-run", "crossed"), "the wake of crossed");

    assert.match(decision().result, /^refused: a merge is already under way/);
    assert.equal(rosterOrder("crossed").merge.by, "owner");
    assert.equal(order("crossed").state, "open");
    assert.equal(waits("crossed"), 1, mergeLog("crossed"));
    release();
    await until(() => order("crossed").state === "merged" && idle("crossed"), "crossed to merge");
    // The foreman acted on the reply.
    assert.equal(rosterOrder("crossed").unreadReply, false);
  });
});

const warning = "A merge is running: this reply may not be read\n";

/** Sends the owner's reply and returns what `sf say` wrote to stderr. */
function say(slug: string, reply: string): string {
  const text = join(root, `${slug}.say`);
  writeFileSync(text, `${reply}\n`);
  const said = sf(["say", `t/${slug}`, "--text-file", text]);
  assert.equal(said.status, 0, said.stderr);
  assert.deepEqual(Object.keys(JSON.parse(said.stdout)), ["order", "slug", "event"]);
  return said.stderr;
}

const settled = (slug: string) =>
  sql("SELECT 1 FROM events WHERE order_id = ? AND settled_at IS NOT NULL", `t/${slug}`).length;

const checkingFixed = (slug: string) => {
  const log = join(PROJECT_STATE_DIR, "orders", slug, "merge.log");
  return until(() => existsSync(log) && mergeLog(slug).includes("running fixed"), `the check of ${slug}`);
};

const mergedIdle = (slug: string) => until(() => order(slug).state === "merged" && idle(slug), `${slug} to merge`);

test("a reply during the owner's merge is warned of, and reported unread once it lands", withPi, async () => {
  await passed("late");
  assert.equal(say("late", "Read me."), "");
  await until(() => settled("late") === 3 && idle("late"), "the first reply of late");
  const prompts = model.prompts.late!.length;
  // The rebased commit needs a check run of its own.
  commitOnMain("before-late", "x\n");
  writeFileSync(hold, "");
  try {
    accepted("late");
    await checkingFixed("late");
    assert.equal(say("late", "Too late."), warning);
  } finally {
    rmSync(hold, { force: true });
  }
  await mergedIdle("late");
  assert.equal(rosterOrder("late").unreadReply, true);
  assert.equal(model.prompts.late!.length, prompts);
});

test("a reply during the foreman's merge is warned of, and reported unread once it lands", withPi, async () => {
  await heldAuto(async (release) => {
    script("tardy");
    await doing("tardy", "waiting");
    commitOnMain("before-tardy", "x\n");
    writeFileSync(hold, "");
    release();
    await checkingFixed("tardy");
    const prompts = model.prompts.tardy!.length;
    assert.equal(say("tardy", "Too late."), warning);
    rmSync(hold);
    await mergedIdle("tardy");
    assert.equal(rosterOrder("tardy").unreadReply, true);
    assert.equal(model.prompts.tardy!.length, prompts);
  });
});

test("a reply during a merge that fails is read by the foreman", withPi, async () => {
  await passed("heard");
  commitOnMain("broken", "x\n");
  try {
    writeFileSync(hold, "");
    try {
      accepted("heard");
      await checkingFixed("heard");
      assert.equal(say("heard", "Still here."), warning);
    } finally {
      rmSync(hold, { force: true });
    }
    await until(() => order("heard").state === "blocked" && idle("heard"), "heard to be blocked");
    assert.ok(model.prompts.heard!.some((prompt) => prompt.includes("the owner says:\nStill here.")));
    assert.equal(rosterOrder("heard").unreadReply, false);
  } finally {
    git(repo, "rm", "-q", "broken");
    git(repo, "commit", "-q", "-m", "mended after heard");
  }
});

test("a reply that was read before the merge is not reported unread", withPi, async () => {
  await passed("early");
  assert.equal(say("early", "Read me."), "");
  await until(() => settled("early") === 3 && idle("early"), "the reply of early");
  await merge("early");
  assert.equal(order("early").state, "merged", mergeLog("early"));
  assert.equal(rosterOrder("early").unreadReply, false);
});

test("a full gate takes no worker proof, keeps the target on a failed suite, and reuses its own passes", options, async () => {
  await underFull(async () => {
    for (const file of ["full-a", "full-b"]) await task("full", file, "yes", "implementer", "sf check setup\n");
    const [main, tip] = [head("main"), head("sf/full")];
    // What the worker of the second task proved on the very commit that is to land.
    assert.deepEqual(
      proofs("full", tip).sort((a, b) => a.name.localeCompare(b.name)),
      ["fixed", "setup", "suite -- full-a", "suite -- full-b"].map((name) => ({ name, passed: 1 })),
    );

    rmSync(ledger, { force: true });
    writeFileSync(failSuite, "");
    await merge("full");
    assert.equal(order("full").reason, `merge: suite failed on ${tip.slice(0, 7)}`, mergeLog("full"));
    assert.equal(head("main"), main);
    assert.deepEqual(noted(), everyCheck(tip));

    rmSync(failSuite);
    rmSync(ledger);
    await merge("full");
    assert.deepEqual(order("full"), { state: "merged", reason: null, merged_commit: tip }, mergeLog("full"));
    assert.equal(head("main"), tip);
    assert.deepEqual(noted(), [`start ${tip}`, `end ${tip}`]);
    assert.deepEqual(ran("full"), ["setup", "fixed", "suite", "suite"]);
  });
});

test("a full gate runs every declared check for an owner's order that names none", options, async () => {
  await underFull(async () => {
    await task("plain", "plain-a", "yes", "planner");
    commitOnMain("before-plain", "x\n");
    rmSync(ledger, { force: true });
    await merge("plain");

    assert.equal(order("plain").state, "merged", mergeLog("plain"));
    assert.equal(order("plain").merged_commit, head("main"));
    assert.deepEqual(noted(), everyCheck(head("main")));
  });
});

test("a full gate runs every declared check for a foreman's order that names none", withPi, async () => {
  await underAuto(withFull, async () => {
    rmSync(ledger, { force: true });
    unchecked("led", brief("led-a"));
    await ended("led");

    assert.equal(order("led").state, "merged", mergeLog("led"));
    assert.equal(order("led").merged_commit, head("main"));
    assert.deepEqual(noted(), everyCheck(head("main")));
  });
});

test("a full gate runs no check when nothing lands", options, async () => {
  await underFull(async () => {
    const { terminal } = started("implementer", "idle", "say Did it.\\nOUTCOME: done");
    await finished(terminal);
    await hc.rm(terminal);
    commitOnMain("before-idle", "x\n");
    const main = head("main");
    rmSync(ledger, { force: true });
    await merge("idle");

    assert.equal(order("idle").state, "merged", mergeLog("idle"));
    assert.equal(head("main"), main);
    assert.deepEqual(noted(), []);
    assert.deepEqual(ran("idle"), []);
  });
});

test("the full checks of two orders of one repository do not interleave", options, async () => {
  await underFull(async () => {
    const slugs = ["lane", "lane-two"];
    for (const slug of slugs) await task(slug, `${slug}-a`, "yes", "planner");
    rmSync(ledger, { force: true });
    writeFileSync(slow, "");
    try {
      for (const slug of slugs) accepted(slug);
      await until(() => slugs.every((slug) => !running("merge-run", slug)), "both merges");
    } finally {
      rmSync(slow);
    }

    for (const slug of slugs) assert.equal(order(slug).state, "merged", mergeLog(slug));
    const last = head("main");
    const first = slugs.map((slug) => order(slug).merged_commit).find((commit) => commit !== last);
    assert.deepEqual(noted(), [...everyCheck(first), ...everyCheck(last)]);
  });
});

test("a full suite that fails the merge reaches the foreman's repair brief", withPi, async () => {
  await underFull(async () => {
    await passed("mend", [
      ["add_task", { role: "implementer", brief: "Mend it.\n\nstub:\nsleep 30" }],
      ["start_attempt", { task: 2 }],
    ]);
    const main = head("main");
    writeFileSync(failSuite, "");
    await merge("mend");
    const attempt = () => sql("SELECT run_dir, terminal FROM attempts WHERE attempt_id = 'mend/implementer/2'")[0];
    await until(() => attempt()?.terminal && idle("mend"), "the second attempt");

    assert.equal(head("main"), main);
    assert.deepEqual(mergeFailures("mend")[0].checks.map((c: { name: string }) => c.name), ["suite"]);
    const told = readFileSync(join(attempt().run_dir, "brief.md"), "utf8");
    const [{ logPath }] = mergeFailures("mend")[0].checks;
    assert.match(told, /## The merge failed the check `suite` /);
    assert.ok(told.includes(`Whole log: ${logPath}\n`), told);
    assert.match(told, /may show only the last package/);
    // The early failure comes before the end of the log, and the lines between are only in the whole log.
    assert.match(told, /✖ failing tests:\n\nearly-broken-test\n[\s\S]*\n…\n[\s\S]*later package passed 100\nBROKEN-SUITE\n~~~~/);
    assert.doesNotMatch(told, /later package passed 50\n/);
    assert.match(readFileSync(logPath, "utf8"), /later package passed 50\n/);
    await hc.kill(attempt().terminal);
    await finished(attempt().terminal);
    await until(() => idle("mend"), "mend to settle");
  });
});
