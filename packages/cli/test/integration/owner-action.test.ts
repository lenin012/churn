// The step that a blocked order leaves the owner (ADR 0091), with stub workers in real hc terminals and a fake model.
import {
  CHURN_STATE_DIR, finished, git, HOME, makeRepo, PROJECT_STATE_DIR, repo, root, churn, started, TEST_LIMIT_MS, until,
  worker,
} from "../env.ts";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { wtDriver } from "@churn/wt";
import {
  addInput, addMerge, blockOrder, createOrder, createRequest, type Db, once, openDb, orderHistory, recordMergeFailure,
} from "../../src/db.ts";
import { mergeRun } from "../../src/merge.ts";
import { sectionOf } from "../brief-layout.ts";
import { type Call, fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { pending, waking } from "../wait-state.ts";

const files = foremanFactory();
const factoryFile = ".factory/factory.yaml";
files[factoryFile] = files[factoryFile]!
  .replace(/fixed: \{ run: .*\}/, 'fixed: { run: "test ! -e broken" }')
  .replace("  id: t\n", '  id: t\n  protectedPaths: ["guard-*"]\n');
makeRepo(files);
const model = await fakeModel(CHURN_STATE_DIR, HOME);
const options = { timeout: TEST_LIMIT_MS };

function withDb<T>(run: (db: Db) => T): T {
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    return run(db);
  } finally {
    db.close();
  }
}
const rows = (sql: string, ...values: string[]) => withDb((db) => db.prepare(sql).all(...values).map((row) => ({ ...row })));
const orderRow = (slug: string) => rows("SELECT * FROM orders WHERE slug = ?", slug)[0]!;
const worktree = (slug: string) => `${repo}.churn-${slug}`;

function rosterOrder(slug: string) {
  const result = churn(["roster", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).repos[0].orders.find((o: { order: string }) => o.order === `t/${slug}`);
}

async function attempt(role: string, slug: string, script: string) {
  const { terminal } = started(role, slug, script);
  await finished(terminal);
}
/** An implementer that writes each file. */
const implement = (slug: string, ...names: string[]) =>
  attempt("implementer", slug, `${names.map((name) => `write ${name} ${slug}\n`).join("")}say Did it.\\nCOMMIT: feat: add ${names.join(" and ")}\\nOUTCOME: done`);

async function ownerMerge(slug: string) {
  const result = churn(["merge", `t/${slug}`]);
  assert.equal(result.status, 0, result.stderr);
  await until(() => !rows("SELECT * FROM merges").length, `the merge of ${slug}`);
}

async function foremanMerge(slug: string, review = false) {
  const refusal = withDb((db) => addMerge(db, `t/${slug}`, "foreman", () => process.pid, { review }));
  assert.equal(refusal, undefined);
  await mergeRun(`t/${slug}`, "foreman");
  // A blocked merge sets it, which would fail this file.
  process.exitCode = 0;
}

function commitOnMain(file: string, text: string) {
  writeFileSync(join(repo, file), text);
  git(repo, "add", file);
  git(repo, "commit", "-q", "-m", `main: ${file}`);
}

const addEvent = (slug: string, kind: "input" | "attempt_ended") =>
  withDb((db) =>
    db.prepare("INSERT INTO events (event_id, order_id, kind, payload, created_at, settled_at) VALUES (?, ?, ?, '{}', ?, ?)")
      .run(`${kind}:${slug}:${Math.random()}`, `t/${slug}`, kind, new Date().toISOString(), new Date().toISOString()));

/** So that the roster wakes no foreman for the order. */
const settle = (slug: string) =>
  withDb((db) =>
    db.prepare("UPDATE events SET settled_at = ? WHERE order_id = ? AND settled_at IS NULL")
      .run(new Date().toISOString(), `t/${slug}`));

/** A work order without a task or a worker. */
function bareOrder(slug: string) {
  withDb((db) =>
    createOrder(db, { factory: "t", repo, slug, title: slug, goal: "The goal.", direct: false, definitionHash: "x" }));
  settle(slug);
}

function say(slug: string, text: string, key?: string) {
  const file = join(root, `${slug}.say`);
  writeFileSync(file, `${text}\n`);
  return churn(["say", `t/${slug}`, "--text-file", file, ...(key ? ["--key", key] : [])]);
}

/** Everything that a refused or repeated reply must leave as it is. */
const snapshot = (slug: string, target = "main") => ({
  target: git(repo, "rev-parse", target),
  order: orderRow(slug),
  records: ["events", "outbox", "decisions", "merges", "foreman_runs", "queued_starts", "command_keys", "attempts"]
    .map((table) => rows(`SELECT * FROM ${table} ORDER BY rowid`)),
});

function assertNotWoken(slug: string) {
  assert.notEqual(spawnSync("pgrep", ["-f", `main.ts (wake-run|merge-run) (--foreman )?t/${slug}$`]).status, 0);
}

/** The foreman's two tool calls for one more task, which is the order's `n`th. */
const delegate = (n: number, role: string, brief: string): Call[] =>
  [["add_task", { role, brief }], ["start_attempt", { task: n }]];

/** Until the order has `tasks` tasks that passed, and the foreman has nothing left to read. */
const worked = (slug: string, tasks: number) =>
  until(
    () =>
      rows("SELECT 1 FROM tasks WHERE order_id = ? AND state = 'passed'", `t/${slug}`).length === tasks &&
      !pending(`t/${slug}`) && !waking(`t/${slug}`),
    `${slug} to have ${tasks} passed tasks`,
  );

/** Runs `run` while the factory on main has a review stage, which is committed so that a landing meets a clean checkout. */
async function withReviewStage(run: () => Promise<void>) {
  const file = join(repo, factoryFile);
  const factory = readFileSync(file, "utf8");
  const reviewer = join(repo, ".factory/workers/reviewer/worker.md");
  const commit = (message: string) => {
    git(repo, "add", "-A", ".factory");
    git(repo, "commit", "-q", "-m", message);
  };
  writeFileSync(
    file,
    factory.replace(
      "      x-churn: { checks: [fixed] }\n      to: end\n",
      `      x-churn: { checks: [fixed] }
      to: review
    review:
      worker: reviewer
      prompt: Review.
      to:
        - stage: work
          when: Changes.
          x-churn: { outcomes: [changes_requested] }
        - stage: end
          when: Approved.
          x-churn: { outcomes: [approve] }
`,
    ),
  );
  mkdirSync(dirname(reviewer), { recursive: true });
  writeFileSync(reviewer, worker("review"));
  commit("a review stage");
  try {
    await run();
  } finally {
    writeFileSync(file, factory);
    rmSync(dirname(reviewer), { recursive: true, force: true });
    commit("no review stage");
  }
}

/** The roster's step for the owner's merge of `target...churn/<slug>`. Returns the output of the diff it names. */
function assertOwnerMerge(slug: string, target: string, protectedPaths: string[]) {
  const raw = orderRow(slug).reason as string;
  const shown = rosterOrder(slug);
  assert.deepEqual(
    { ...shown.ownerAction, protectedPaths: [...shown.ownerAction.protectedPaths].sort() },
    { kind: "merge", protectedPaths },
  );
  const diff = `git -C '${repo}' diff '${target}...churn/${slug}'`;
  const head = git(repo, "rev-parse", `churn/${slug}`).slice(0, 7);
  assert.equal(
    shown.reason,
    `${raw}. Read the change at commit \`${head}\` with \`${diff}\`, then run \`churn merge t/${slug}\`. To send it ` +
      `back instead, put what to change in a file and run \`churn say t/${slug} --text-file <file>\``,
  );
  assert.equal(orderRow(slug).reason, raw);
  // From outside the repository, as the owner may paste it anywhere.
  return execFileSync("/bin/sh", ["-c", diff], { cwd: root, encoding: "utf8" });
}

test("a protected block names the exact paths and the owner's commands", options, async () => {
  await implement("protected", "guard-a", "plain-file");
  writeFileSync(join(worktree("protected"), "guard-b, c"), "by hand\n");
  git(worktree("protected"), "add", "guard-b, c");
  git(worktree("protected"), "commit", "-q", "-m", "by hand");
  const main = git(repo, "rev-parse", "main");
  await foremanMerge("protected");

  assert.equal(git(repo, "rev-parse", "main"), main);
  assert.equal(orderRow("protected").state, "blocked");
  assert.match(
    orderRow("protected").reason as string,
    /^merge: changes protected paths (guard-a, guard-b, c|guard-b, c, guard-a); only the owner merges it$/,
  );
  const output = assertOwnerMerge("protected", "main", ["guard-a", "guard-b, c"]);
  assert.match(output, /^diff --git a\/plain-file b\/plain-file$/m);
});

test("a repeat of a reply's key returns the first result, and changes and wakes nothing", options, () => {
  const first = { order: "t/protected", slug: "protected", event: "input:seeded" };
  withDb((db) => once(db, "say", "seeded", () => first));
  const seeded = snapshot("protected");
  const replayed = say("protected", "approved", "seeded");
  assert.equal(replayed.status, 0, replayed.stderr);
  assert.deepEqual(JSON.parse(replayed.stdout), first);
  assert.deepEqual(snapshot("protected"), seeded);
  assertNotWoken("protected");
});

test("the owner's merge lands a protected block and leaves no step", options, async () => {
  await ownerMerge("protected");

  assert.equal(orderRow("protected").state, "merged");
  assert.equal(orderRow("protected").owner_action, null);
  assert.equal(rosterOrder("protected").ownerAction, null);
  assert.equal(rosterOrder("protected").reason, null);
  assert.equal(git(repo, "show", "main:guard-b, c"), "by hand");
});

test("a reviewed change is sent back, revised, reviewed again and stops again", options, () =>
  withReviewStage(async () => {
    const review = (verdict: string) => attempt("reviewer", "sent", `stub reviewer:\nsay OUTCOME: ${verdict}`);
    await implement("sent", "guard-sent", "plain-sent");
    await review("changes_requested");
    await implement("sent", "fixed-sent");
    await review("approve");
    const main = git(repo, "rev-parse", "main");
    await foremanMerge("sent", true);
    assert.equal(orderRow("sent").state, "blocked");
    const rejections = () => withDb((db) => orderHistory(db, "t/sent").rejections);
    assert.equal(rejections(), 1);
    // So that the foreman is asked only about what follows the reply.
    settle("sent");

    model.scripts.sent = (prompt) => {
      if (prompt.includes("Event: the owner sent the change back")) {
        return delegate(5, "implementer", "Revise.\n\nstub:\nwrite revised yes\nsay COMMIT: fix: revise the change\\nOUTCOME: done");
      }
      if (prompt.includes("sent/implementer/3 of task")) {
        return delegate(6, "reviewer", "Review.\n\nstub reviewer:\nsay OUTCOME: changes_requested");
      }
      if (prompt.includes("sent/reviewer/3 of task")) {
        return delegate(7, "implementer", "Fix.\n\nstub:\nwrite revised-again yes\nsay COMMIT: fix: address the revision review\\nOUTCOME: done");
      }
      return prompt.includes("sent/implementer/4 of task")
        ? delegate(8, "reviewer", "Review.\n\nstub reviewer:\nsay OUTCOME: approve")
        : [];
    };
    const words = "Also write the file `revised`.\n  Keep $HOME as it is.";
    // Nothing is awaited up to the merge, so the fake model cannot answer the foreman before it is refused.
    const sent = say("sent", words, "sent-back");
    assert.equal(sent.status, 0, sent.stderr);
    const reply = JSON.parse(sent.stdout);
    assert.deepEqual(reply, { order: "t/sent", slug: "sent", event: reply.event });
    assert.match(sent.stderr, /^Taken as a direction to revise: a reply approves and lands nothing\./m);
    assert.equal(rejections(), 0);

    const counts = () => ["events", "tasks"].map((table) => rows(`SELECT 1 FROM ${table} WHERE order_id = 't/sent'`).length);
    const before = counts();
    const repeated = say("sent", words, "sent-back");
    assert.equal(repeated.status, 0, repeated.stderr);
    assert.deepEqual(JSON.parse(repeated.stdout), reply);
    assert.deepEqual(counts(), before);
    const early = churn(["merge", "t/sent"]);
    assert.equal(early.status, 1, early.stdout);
    assert.match(early.stderr, /no task has revised it/);
    assert.equal(git(repo, "rev-parse", "main"), main);

    await worked("sent", 8);
    assert.equal(git(worktree("sent"), "log", "-1", "--format=%s"), "fix: address the revision review");
    const briefOf = (attemptId: string) =>
      readFileSync(join(rows("SELECT run_dir FROM attempts WHERE attempt_id = ?", attemptId)[0]!.run_dir as string, "brief.md"), "utf8");
    const revision = briefOf("sent/implementer/3");
    assert.ok(revision.includes(`## The owner's directions\n\n${words}`), revision);
    const again = briefOf("sent/reviewer/3");
    assert.ok(again.includes(words), again);
    assert.match(again, /reported `approve`/);
    const fix = sectionOf(again, "The fix diff");
    assert.deepEqual(fix.match(/^diff --git .*$/gm), ["diff --git a/revised b/revised"]);
    // The revision was done with that review, and the next one must still judge against the owner's words.
    const later = briefOf("sent/reviewer/4");
    assert.match(later, /reported `changes_requested`/);
    assert.ok(sectionOf(later, "The owner's directions").includes(words), later);

    assert.equal(orderRow("sent").state, "open", String(orderRow("sent").reason));
    await foremanMerge("sent", true);
    assert.equal(orderRow("sent").state, "blocked");
    assertOwnerMerge("sent", "main", ["guard-sent"]);
    assert.equal(git(repo, "rev-parse", "main"), main);

    await ownerMerge("sent");
    assert.equal(orderRow("sent").state, "merged");
    assert.equal(git(repo, "show", "main:revised"), "yes");
  }));

test("a block for want of any check is the owner's merge, with no path, and can be sent back", options, async () => {
  const file = join(repo, factoryFile);
  const factory = readFileSync(file, "utf8");
  writeFileSync(
    file,
    factory.replace(/  checks:\n    fixed: .*\n/, "").replace("      x-churn: { checks: [fixed] }\n", ""),
  );
  try {
    await implement("unproved", "unproved-file");
    await foremanMerge("unproved");

    assert.equal(
      orderRow("unproved").reason,
      "merge: no check proved it: its tasks name none and the factory declares none; only the owner merges it",
    );
    assert.match(assertOwnerMerge("unproved", "main", []), /unproved-file/);

    settle("unproved");
    model.scripts.unproved = (prompt) =>
      prompt.includes("Event: the owner sent the change back")
        ? delegate(2, "implementer", "Revise.\n\nstub:\nwrite revised-unproved yes\nsay COMMIT: fix: revise the unproved change\\nOUTCOME: done")
        : [];
    const main = git(repo, "rev-parse", "main");
    const sent = say("unproved", "Add one more file.");
    assert.equal(sent.status, 0, sent.stderr);
    await worked("unproved", 2);
    assert.equal(orderRow("unproved").state, "open", String(orderRow("unproved").reason));
    assert.equal(git(repo, "rev-parse", "main"), main);
    await foremanMerge("unproved");
    assert.match(assertOwnerMerge("unproved", "main", []), /revised-unproved/);
    assert.equal(git(repo, "rev-parse", "main"), main);
  } finally {
    writeFileSync(file, factory);
  }
});

test("a feature slice's diff is against its feature branch", options, () =>
  withReviewStage(async () => {
    const target = "churn-feature/a-feature";
    git(repo, "switch", "-q", "-c", target);
    commitOnMain("only-on-feature", "x\n");
    git(repo, "switch", "-q", "main");
    await implement("slice", "guard-slice", "plain-slice");
    withDb((db) => {
      const requestId = createRequest(db, { repo, text: "Add a feature." });
      db.prepare("INSERT INTO features (request_id, repo, title, target, brief, created_at) VALUES (?, ?, ?, ?, '{}', ?)")
        .run(requestId, repo, "A feature", target, new Date().toISOString());
      db.prepare("INSERT INTO feature_slices (order_id, feature_id, slice_id) VALUES ('t/slice', ?, 's1')").run(requestId);
    });
    // The goal in the review's brief holds the implementer's script, so this one names its role.
    await attempt("reviewer", "slice", "stub reviewer:\nsay OUTCOME: approve");
    const tip = git(repo, "rev-parse", target);
    await foremanMerge("slice", true);

    assert.equal(git(repo, "rev-parse", target), tip);
    const output = assertOwnerMerge("slice", target, ["guard-slice"]);
    assert.match(output, /plain-slice/);
    assert.doesNotMatch(output, /only-on-feature/);
  }));

test("a block of the earlier code is read by its whole reason, and a new one is not", options, () => {
  const texts: [string, string, string[]][] = [
    ["old-paths", "merge: changes protected paths guard-a, guard-b; only the owner merges it", ["guard-a", "guard-b"]],
    [
      "old-unproved",
      "merge: no check proved it: its tasks name none and the factory declares none; only the owner merges it",
      [],
    ],
  ];
  for (const [slug, reason, protectedPaths] of texts) {
    bareOrder(slug);
    withDb((db) =>
      db.prepare("UPDATE orders SET state = 'blocked', reason = ?, owner_action = NULL WHERE slug = ?").run(reason, slug));

    const shown = rosterOrder(slug);
    assert.deepEqual(shown.ownerAction, { kind: "merge", protectedPaths });
    assert.equal(shown.reason, `${reason}. \`churn merge t/${slug}\``);
    // Added and settled in one opening, so that no roster wakes a foreman for it.
    withDb((db) => {
      const event = addInput(db, `t/${slug}`, "Rename it.");
      const stored = db.prepare("SELECT payload FROM events WHERE event_id = ?").get(event)!.payload as string;
      assert.deepEqual(JSON.parse(stored), { text: "Rename it.", revisesAfter: 0, budgetAfter: null });
    });
    settle(slug);
    assert.equal(orderRow(slug).state, "open");

    bareOrder(`new-${slug}`);
    withDb((db) => blockOrder(db, `t/new-${slug}`, reason));
    assert.deepEqual(rosterOrder(`new-${slug}`).ownerAction, { kind: "reply" });
    assert.equal(rosterOrder(`new-${slug}`).reason, reason);
  }
});

const rerun = (slug: string) => `Fix what stopped the merge, then run \`churn merge t/${slug}\``;
const tell = (slug: string) =>
  `Fix what stopped the merge, or describe how in a file, then run \`churn say t/${slug} --text-file <file>\``;

function assertFix(slug: string, diagnostic: string, next: string) {
  assert.equal(orderRow(slug).state, "blocked");
  assert.equal(orderRow(slug).reason, diagnostic);
  const shown = rosterOrder(slug);
  assert.deepEqual(shown.ownerAction, { kind: "fix" });
  assert.equal(shown.reason, `${diagnostic}. ${next}`);
}

test("a dirty worktree is to be fixed, by the command of whoever asked", options, async () => {
  for (const slug of ["dirty-owner", "dirty-foreman"]) {
    await implement(slug, `${slug}-file`);
    writeFileSync(join(worktree(slug), "loose"), "x\n");
  }
  await ownerMerge("dirty-owner");
  assertFix("dirty-owner", `merge: uncommitted changes in ${worktree("dirty-owner")}`, rerun("dirty-owner"));
  await foremanMerge("dirty-foreman");
  assertFix("dirty-foreman", `merge: uncommitted changes in ${worktree("dirty-foreman")}`, tell("dirty-foreman"));
});

test("an unresolved conflict is to be fixed", options, async () => {
  await implement("stuck", "stuck-file");
  commitOnMain("stuck-file", "main\n");
  await wtDriver.leaveConflict(worktree("stuck"), "main");
  await ownerMerge("stuck");
  assertFix("stuck", "merge: the branch holds an unresolved conflict", rerun("stuck"));
});

test("a failed check with no repair left is to be fixed, and a reply allows more", options, async () => {
  await implement("spent", "spent-file");
  addEvent("spent", "input");
  for (let n = 0; n < 2; n++) {
    assert.ok(withDb((db) => recordMergeFailure(db, "t/spent", { cause: "conflict", files: ["x"] }, 2)));
  }
  // Only an event after the failed merge allows the foreman another.
  addEvent("spent", "attempt_ended");
  settle("spent");
  commitOnMain("broken", "x\n");
  try {
    await foremanMerge("spent");
  } finally {
    git(repo, "rm", "-q", "broken");
    git(repo, "commit", "-q", "-m", "mended");
  }

  const head = git(worktree("spent"), "rev-parse", "--short=7", "HEAD");
  assertFix(
    "spent",
    `merge: fixed failed on ${head}`,
    "The repairs are used up: a reply allows more. Run `churn say t/spent --text-file <file>`",
  );
});

test("a merge that died twice is to be fixed", options, () => {
  for (const [slug, by, next] of [["died-owner", "owner", rerun], ["died-foreman", "foreman", tell]] as const) {
    bareOrder(slug);
    withDb((db) =>
      db.prepare(
        `INSERT INTO merges (order_id, pid, started, asked_at, doing, asked_by, restarted)
         VALUES (?, ?, 'long ago', ?, 'checking', ?, 1)`,
      ).run(`t/${slug}`, process.pid, new Date().toISOString(), by));
    const result = churn(["reconcile"]);
    assert.equal(result.status, 0, result.stderr);
    assertFix(slug, "merge: the merge process died, and so did the one started in its place", next(slug));
  }
});

test("the step lives as long as the block", options, () => {
  const merge = { action: { kind: "merge" as const, protectedPaths: ["guard-a"] }, next: "Merge it" };
  bareOrder("cleared");
  withDb((db) => blockOrder(db, "t/cleared", "first", merge));
  assert.deepEqual(rosterOrder("cleared").ownerAction, merge.action);

  assert.ok(withDb((db) => recordMergeFailure(db, "t/cleared", { cause: "review" }, 2)));
  settle("cleared");
  assert.equal(orderRow("cleared").owner_action, null);
  assert.deepEqual([rosterOrder("cleared").ownerAction, rosterOrder("cleared").reason], [null, null]);

  withDb((db) => blockOrder(db, "t/cleared", "second", merge));
  withDb((db) => blockOrder(db, "t/cleared", "third"));
  assert.deepEqual([rosterOrder("cleared").ownerAction, rosterOrder("cleared").reason], [{ kind: "reply" }, "third"]);

  bareOrder("first-in-line");
  bareOrder("behind");
  withDb((db) =>
    db.prepare("INSERT INTO order_dependencies (order_id, depends_on, reason) VALUES ('t/behind', 't/first-in-line', ?)")
      .run("They change the same file."));
  assert.equal(rosterOrder("behind").waitsFor.length, 1);
  assert.equal(rosterOrder("behind").ownerAction, null);
});
