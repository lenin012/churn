// A whole feature from hand-in to the default branch: the real pi against a fake model, which only answers the foreman.
import { git, HOME, makeRepo, PROJECT_STATE_DIR, repo, root, sf, SF_STATE_DIR, TEST_LIMIT_MS, until, worker } from "./env.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { handInDraft } from "../src/curate.ts";
import {
  addAnswer, alive, createOrder, createRequest, finishRequest, joinLine, lineTickets, openDb, removeTicket, rosterRows,
} from "../src/db.ts";
import type { FeatureDraft } from "../src/draft.ts";
import { roster } from "../src/roster.ts";
import { pathsOfRequest } from "../src/state.ts";
import { type Call, fakeModel, withoutPi } from "./fake.ts";
import { foremanWorker } from "./foreman-factory.ts";

const ledger = join(root, "ledger");
/** A check that records its start and end. It takes a while, so that two that overlap show it. */
const logged = (name: string, extra = "", then = "") => {
  const line = (edge: string) => `echo "${edge} ${name} $(git branch --show-current) $(git rev-parse HEAD)" >> ${ledger}`;
  return `{ run: '${line("start")}; sleep 1; ${line("end")}${then}'${extra} }`;
};
// The test check fails while a file `need-X` has no `X` beside it, and once for the file `flaky` outside the repository.
const flaky = join(root, "flaky");
const failures =
  `; for f in need-*; do test ! -e $f || test -e \${f#need-} || { echo MISSING-\${f#need-}; exit 1; }; done` +
  `; test ! -e ${flaky} || { rm ${flaky}; echo FLAKY; exit 1; }`;

makeRepo({
  ".factory/factory.yaml": `schemaVersion: "0.2.0"
name: test
description: A factory for tests.
codeForges: [github]
repositories:
  - owner: example
    name: test
workerDefaults:
  harness:
    type: stub
    model: none
x-sf:
  id: t
  account: personal
  protectedPaths: ["guard-*"]
  merge:
    target: main
    policy: auto
  limits:
    workers: 4
    attempts: 2
  checks:
    install: ${logged("install", ", workerDefault: false")}
    typecheck: ${logged("typecheck")}
    test: ${logged("test", "", failures)}
blueprint:
  worker: foreman
  start:
    to: plan
  stages:
    plan:
      worker: planner
      prompt: Plan.
      to: work
    work:
      worker: implementer
      prompt: Do the work.
      x-sf: { checks: [typecheck] }
      to: review
    review:
      worker: reviewer
      prompt: Review.
      to:
        - stage: work
          when: Changes.
          x-sf: { outcomes: [changes_requested] }
        - stage: end
          when: Approved.
          x-sf: { outcomes: [approve] }
    finish:
      worker: tester-fixer
      prompt: Verify.
      x-sf: { checks: [install, typecheck, test] }
      to: end
`,
  ".factory/workers/foreman/worker.md": foremanWorker,
  ".factory/workers/planner/worker.md": worker("spec"),
  ".factory/workers/implementer/worker.md": worker("implement"),
  ".factory/workers/reviewer/worker.md": worker("review"),
  ".factory/workers/tester-fixer/worker.md": worker("verify"),
});
const model = await fakeModel(SF_STATE_DIR!, HOME!);
const options = { skip: withoutPi, timeout: TEST_LIMIT_MS };
const database = join(PROJECT_STATE_DIR, "sf.sqlite");

function withDb<T>(use: (db: ReturnType<typeof openDb>) => T): T {
  const db = openDb(database);
  try {
    return use(db);
  } finally {
    db.close();
  }
}
const rows = (sql: string) => withDb((db) => db.prepare(sql).all().map((row) => ({ ...row }) as Record<string, string>));
const orderOf = (slug: string) => rows(`SELECT state, reason, merged_commit FROM orders WHERE order_id = 't/${slug}'`)[0]!;
const attemptsOf = (slug: string) =>
  rows(`SELECT attempt_id, role FROM attempts JOIN tasks USING (task_id) WHERE attempts.order_id = 't/${slug}'
    ORDER BY attempts.rowid`);
const rolesOf = (slug: string) => attemptsOf(slug).map(({ role }) => role);
const briefOf = (attemptId: string) =>
  readFileSync(join(rows(`SELECT run_dir FROM attempts WHERE attempt_id = '${attemptId}'`)[0]!.run_dir!, "brief.md"), "utf8");
const mergeFailures = (slug: string) =>
  rows(`SELECT payload FROM events WHERE order_id = 't/${slug}' AND kind = 'merge_failed' ORDER BY rowid`)
    .map(({ payload }) => JSON.parse(payload!));
const testProofs = (slug: string) =>
  rows(`SELECT commit_sha, passed FROM proofs WHERE order_id = 't/${slug}' AND name = 'test'
    AND instr(log_path, '/merge/') ORDER BY rowid`);
const ledgerLines = () =>
  readFileSync(ledger, "utf8").trim().split("\n").map((line) => {
    const [edge, check, branch, commit] = line.split(" ") as [string, string, string, string];
    return { edge, check, branch, commit };
  });

const mainHead = () => git(repo, "rev-parse", "main");

function commitOnMain(file: string, text = "yes") {
  writeFileSync(join(repo, file), `${text}\n`);
  git(repo, "add", file);
  git(repo, "commit", "-q", "-m", `main: ${file}`);
  return mainHead();
}

/** Makes the test check fail on every commit of main that lacks `file`, while `run` runs. */
async function needing(file: string, run: (main: string) => Promise<void>) {
  try {
    await run(commitOnMain(`need-${file}`));
  } finally {
    git(repo, "rm", "-q", `need-${file}`);
    git(repo, "commit", "-q", "-m", `no need of ${file}`);
  }
}

const inLine = () => withDb((db) => lineTickets(db, repo).length);

/** Takes the first place in the repository's line, so that every merge and diagnostic waits until it is released. */
function holdLine() {
  return withDb((db) => {
    // A ticket names a work order. A cancelled one is never woken.
    const { orderId } = createOrder(db, {
      factory: "t", repo, slug: "ahead", title: "Ahead", goal: "Hold the line.", direct: true, definitionHash: "",
    });
    db.prepare("UPDATE orders SET state = 'cancelled' WHERE order_id = ?").run(orderId);
    const ticket = joinLine(db, { orderId, repo, pid: process.pid });
    return () => withDb((db) => removeTicket(db, ticket));
  });
}

const slice = (id: string, title: string, after: string[]): FeatureDraft["slices"][number] => ({
  id, title, kind: "feat", change: `Change ${title}.`, outcome: `${title} holds.`,
  proof: { check: "inspect", where: title, shows: `${title} is written.` }, touches: [], adds: [], after,
});

/**
 * Hands in a feature after a question. The owner's stored answer reaches the tester-fixer's brief, so it carries that
 * worker's stub scripts, one for each of its attempts.
 */
async function enroll(title: string, slices: FeatureDraft["slices"], ...scripts: string[]) {
  const feature: FeatureDraft = {
    title,
    need: `${title} is missing.`,
    evidence: [],
    decisions: { follows: ["0032"], needs_adr: null },
    assumptions: [],
    decided: [{ field: "need", text: "The first." }],
    slices,
  };
  const stubs = scripts.map((script, i) => `stub tester-fixer/${i + 1}:\n${script}\nsay Verified.\\nOUTCOME: done`);
  const db = openDb(database);
  try {
    const requestId = createRequest(db, { repo, text: "Add a feature." });
    finishRequest(db, requestId, {
      kind: "questions",
      questions: [{ field: "need", question: "Which one?", options: ["a", "b"], default: "a", blocks: true }],
    });
    addAnswer(db, requestId, `The first.\n\n${stubs.join("\n")}`);
    finishRequest(db, requestId, { kind: "feature", feature });
    await handInDraft(pathsOfRequest(requestId), db, requestId);
    return requestId;
  } finally {
    db.close();
  }
}

/** A foreman of a landing order, which gives each failed merge to another task of the tester-fixer. */
function repairing(failed: () => void = () => {}) {
  let task = 1;
  return (prompt: string): Call[] => {
    if (!prompt.includes("Event: the merge failed")) return [];
    failed();
    return [["add_task", { role: "tester-fixer", brief: "Repair it." }], ["start_attempt", { task: ++task }]];
  };
}

/**
 * A foreman that has a slice implemented and reviewed until a review approves it, and then merges it. A failed merge
 * goes to the tester-fixer, whose change is reviewed again unless the approval still counts.
 */
function deliver(slug: string, verdicts: string[], repair = "") {
  let tasks = 0;
  const run = (role: string, script: string): Call[] => [
    ["add_task", { role, brief: `Do it.\n\nstub:\n${script}` }],
    ["start_attempt", { task: ++tasks }],
  ];
  // The implementer and the reviewer ask for checks and tests, and get at most the typecheck.
  const implement = (text: string) =>
    run("implementer", `write ${slug} ${text}\nsf check test\nsf check\nsay Did it.\\nOUTCOME: done`);
  const review = () => run("reviewer", `sf check test\nsay OUTCOME: ${verdicts.shift()}`);
  return (prompt: string): Call[] => {
    if (prompt.includes("a new work order")) return implement("yes");
    if (prompt.includes("The review approved the change.")) return [["merge", {}]];
    if (prompt.includes("(implementer) ended.")) return review();
    if (prompt.includes("Event: the merge failed")) return run("tester-fixer", `${repair}\nsay Repaired.\\nOUTCOME: done`);
    if (prompt.includes("(tester-fixer) ended.")) {
      return prompt.includes("and it still counts") ? [["merge", {}]] : review();
    }
    return prompt.includes("(reviewer) ended.") ? implement("fixed") : [];
  };
}

const merged = async (slug: string) => {
  await until(() => orderOf(slug).state !== "open", `${slug} to settle`);
  assert.equal(orderOf(slug).state, "merged", orderOf(slug).reason);
  await until(() => !rows("SELECT * FROM merges").length, "the merges to end");
};

const blocked = (slug: string) =>
  until(() => orderOf(slug).state === "blocked" && !rows("SELECT * FROM merges").length, `${slug} to be blocked`);

test("slices land on the feature branch, and the proved whole feature lands on main", options, async () => {
  const landing = "land-a-proved-feature";
  model.scripts["proof-one"] = deliver("proof-one", ["changes_requested", "approve"]);
  model.scripts["proof-two"] = deliver("proof-two", ["approve"]);
  const main = mainHead();
  let moved: string;
  const slices = [slice("s1", "proof-one", []), slice("s2", "proof-two", ["s1"])];
  // Main moves while the landing waits in line, so that the merge has to rebase.
  const release = holdLine();
  try {
    await enroll("A proved feature", slices, "write verified yes");
    await until(() => inLine() === 2, "the landing to wait");
    assert.equal(mainHead(), main);
    moved = commitOnMain("moved");
  } finally {
    release();
  }
  await merged(landing);

  for (const slug of ["proof-one", "proof-two"]) assert.equal(orderOf(slug).state, "merged");
  assert.deepEqual(rolesOf("proof-one"), ["implementer", "reviewer", "implementer", "reviewer"]);
  assert.match(briefOf(attemptsOf("proof-one")[3]!.attempt_id!), /^\+fixed$/m);

  assert.deepEqual(rolesOf(landing), ["tester-fixer"]);
  const brief = briefOf(attemptsOf(landing)[0]!.attempt_id!);
  for (const part of ["A proved feature is missing.", "## Draft decisions", '"0032"', "The first."]) {
    assert.ok(brief.includes(part), part);
  }
  for (const { title, outcome, proof } of slices) {
    for (const part of [`Outcome: ${outcome}`, `Proof (inspect, ${proof.where}): ${proof.shows}`]) {
      assert.ok(brief.includes(part), `${title}: ${part}`);
    }
  }
  assert.deepEqual(brief.match(/^diff --git .*$/gm), [
    "diff --git a/proof-one b/proof-one",
    "diff --git a/proof-two b/proof-two",
  ]);

  const candidate = orderOf(landing).merged_commit!;
  assert.equal(mainHead(), candidate);
  assert.equal(git(repo, "rev-parse", `${candidate}~${git(repo, "rev-list", "--count", `${moved}..${candidate}`)}`), moved);
  const proofs = rows(`SELECT name, commit_sha, passed FROM proofs WHERE order_id = 't/${landing}'
    AND instr(log_path, '/merge/') ORDER BY rowid`);
  assert.deepEqual(proofs, ["install", "typecheck", "test"].map((name) => ({ name, commit_sha: candidate, passed: 1 })));
  const lines = ledgerLines();
  for (const name of ["install", "typecheck", "test"]) {
    const runs = lines.filter(({ check, commit }) => check === name && commit === candidate);
    assert.deepEqual(runs.map(({ edge }) => edge), ["start", "end"], name);
  }
  // Only the landing order ran anything besides the typecheck.
  assert.deepEqual(
    [...new Set(lines.filter(({ check }) => check !== "typecheck").map(({ branch }) => branch))],
    [`sf/${landing}`],
  );
});

test("two ready features and a diagnostic take turns, and the diagnostic proves nothing", options, async () => {
  const landings = ["land-a-diagnosed-feature", "land-a-plain-feature"] as const;
  for (const slug of ["queue-one", "queue-two"]) model.scripts[slug] = deliver(slug, ["approve"]);
  writeFileSync(ledger, "");
  // Holds the line until the diagnostic and a landing wait in it together.
  const release = holdLine();
  try {
    await enroll("A diagnosed feature", [slice("s1", "queue-one", [])], "write diagnosed yes\nsf check test");
    await enroll("A plain feature", [slice("s1", "queue-two", [])], "write plain yes");
    await until(() => inLine() === 3, "the diagnostic and a landing to wait");
    assert.deepEqual(ledgerLines().filter(({ check }) => check !== "typecheck"), []);
  } finally {
    release();
  }
  for (const slug of landings) await merged(slug);

  // The diagnostic ran one test, and each landing ran an install and a test. No two overlapped.
  const turns = ledgerLines().filter(({ check }) => check !== "typecheck");
  assert.equal(turns.length, 10);
  for (let i = 0; i < turns.length; i += 2) {
    assert.deepEqual(turns[i + 1], { ...turns[i]!, edge: "end" });
    assert.equal(turns[i]!.edge, "start");
  }
  const [diagnosed] = landings;
  assert.equal(turns.filter(({ check, branch }) => check === "test" && branch === `sf/${diagnosed}`).length, 4);
  assert.deepEqual(
    rows(`SELECT commit_sha, instr(log_path, '/merge/') > 0 AS merge FROM proofs
      WHERE order_id = 't/${diagnosed}' AND name = 'test'`),
    [{ commit_sha: orderOf(diagnosed).merged_commit, merge: 1 }],
  );
});

test("a failed candidate leaves main, and its repair waits in line again and lands once proved", options, async () => {
  const landing = "land-a-mended-feature";
  model.scripts["mend-one"] = deliver("mend-one", ["approve"]);
  await needing("mended", async (main) => {
    let release: (() => void) | undefined;
    let atFailure: string | undefined;
    model.scripts[landing] = repairing(() => {
      atFailure = mainHead();
      release = holdLine();
    });
    try {
      await enroll("A mended feature", [slice("s1", "mend-one", [])], "", "write mended yes");
      await until(() => release && inLine() === 2, "the repaired candidate to wait");
      assert.deepEqual([atFailure, mainHead(), orderOf(landing).state], [main, main, "open"]);
    } finally {
      release?.();
    }
    await merged(landing);

    const [failure, ...more] = mergeFailures(landing);
    assert.deepEqual([failure.cause, more], ["check", []]);
    const told = briefOf(attemptsOf(landing)[1]!.attempt_id!);
    assert.ok(told.includes(`## The merge failed the check \`test\` on the commit \`${failure.commit}\` rebased onto main`));
    assert.ok(told.includes(`(full log: \`${failure.checks[0].logPath}\`)`));
    assert.match(told, /~~~~\nMISSING-mended\n~~~~/);
    const candidate = orderOf(landing).merged_commit!;
    assert.equal(mainHead(), candidate);
    assert.deepEqual(testProofs(landing), [
      { commit_sha: failure.commit, passed: 0 },
      { commit_sha: candidate, passed: 1 },
    ]);
  });
});

test("the tester-fixer resolves a conflict with main, and the feature lands", options, async () => {
  const landing = "land-a-clashing-feature";
  model.scripts["clash-one"] = deliver("clash-one", ["approve"]);
  model.scripts[landing] = repairing();
  const release = holdLine();
  try {
    await enroll("A clashing feature", [slice("s1", "clash-one", [])], "", "write clash-one both");
    await until(() => inLine() === 2, "the landing to wait");
    commitOnMain("clash-one", "main");
  } finally {
    release();
  }
  await merged(landing);

  assert.deepEqual(mergeFailures(landing), [{ cause: "conflict", files: ["clash-one"] }]);
  assert.match(briefOf(attemptsOf(landing)[1]!.attempt_id!), /## Resolve the conflict first[\s\S]*\n- clash-one\n/);
  assert.equal(mainHead(), orderOf(landing).merged_commit);
  assert.equal(git(repo, "show", "main:clash-one"), "both");
});

test("a check that keeps failing blocks the landing at the limit, and main stays", options, async () => {
  const landing = "land-a-hopeless-feature";
  model.scripts["hope-one"] = deliver("hope-one", ["approve"]);
  model.scripts[landing] = repairing();
  await needing("hope", async (main) => {
    await enroll("A hopeless feature", [slice("s1", "hope-one", [])], "", "", "");
    await blocked(landing);

    assert.match(orderOf(landing).reason!, /^merge: test failed on [0-9a-f]{7}$/);
    assert.equal(mergeFailures(landing).length, 2);
    assert.deepEqual(rolesOf(landing), ["tester-fixer", "tester-fixer", "tester-fixer"]);
    assert.equal(mainHead(), main);
  });
});

test("a standalone order gets a tester-fixer only after a failure, and a review only after its change", options, async () => {
  const order = (slug: string, repair?: string) => {
    model.scripts[slug] = deliver(slug, ["approve", "approve"], repair);
    const goal = join(root, `${slug}.goal`);
    writeFileSync(goal, "The goal.\n");
    const made = sf(["order", "--title", slug, "--goal-file", goal, "--direct"]);
    assert.equal(made.status, 0, made.stderr);
  };

  order("alone-clean");
  await merged("alone-clean");
  assert.deepEqual(rolesOf("alone-clean"), ["implementer", "reviewer"]);
  assert.deepEqual(mergeFailures("alone-clean"), []);

  await needing("patched", async () => {
    order("alone-changed", "write patched yes");
    await merged("alone-changed");
  });
  assert.deepEqual(rolesOf("alone-changed"), ["implementer", "reviewer", "tester-fixer", "reviewer"]);
  assert.equal(mergeFailures("alone-changed").length, 1);

  writeFileSync(flaky, "");
  order("alone-unchanged");
  await merged("alone-unchanged");
  assert.deepEqual(rolesOf("alone-unchanged"), ["implementer", "reviewer", "tester-fixer"]);
  assert.equal(mergeFailures("alone-unchanged").length, 1);
});

test("the foreman may not land a protected path of a feature, and the owner may", options, async () => {
  const landing = "land-a-guarded-feature";
  model.scripts["ward-one"] = deliver("ward-one", ["approve"]);
  const main = mainHead();
  await enroll("A guarded feature", [slice("s1", "ward-one", [])], "write guard-one yes");
  await blocked(landing);
  assert.equal(orderOf(landing).reason, "merge: changes protected paths guard-one; only the owner merges it");
  assert.equal(mainHead(), main);

  const asked = sf(["merge", `t/${landing}`]);
  assert.equal(asked.status, 0, asked.stderr);
  await until(() => orderOf(landing).state === "merged" && !rows("SELECT * FROM merges").length, "the owner's merge");
  assert.equal(mainHead(), orderOf(landing).merged_commit);
  assert.deepEqual(rolesOf(landing), ["tester-fixer"]);
});

test("a reconcile after a killed merge lands the feature once, with no second handoff", options, async () => {
  const landing = "land-an-interrupted-feature";
  model.scripts["halt-one"] = deliver("halt-one", ["approve"]);
  const merge = () => Number(rows(`SELECT pid FROM merges WHERE order_id = 't/${landing}'`)[0]!.pid);
  const release = holdLine();
  try {
    await enroll("An interrupted feature", [slice("s1", "halt-one", [])], "write halted yes");
    await until(() => inLine() === 2, "the landing to wait");
    const pid = merge();
    process.kill(pid, "SIGKILL");
    await until(() => !alive(pid), "the killed merge to end");
    const reconciled = sf(["reconcile"]);
    assert.equal(reconciled.status, 0, reconciled.stderr);
    assert.notEqual(merge(), pid);
  } finally {
    release();
  }
  await merged(landing);

  assert.equal(mainHead(), orderOf(landing).merged_commit);
  assert.deepEqual(rolesOf(landing), ["tester-fixer"]);
  assert.equal(testProofs(landing).length, 1);
  const landed = rows(`SELECT 1 FROM outbox WHERE name = 'order.merged' AND json_extract(data, '$.id') = 't/${landing}'`);
  assert.equal(landed.length, 1);
});

test("the roster shows a feature's progress and its place in its own project's line", options, async () => {
  const landing = "land-a-tracked-feature";
  const [first, second] = ["t/track-one", "t/track-two"] as const;
  model.scripts["track-one"] = deliver("track-one", ["approve"]);
  const gate = Promise.withResolvers<void>();
  const rest = deliver("track-two", ["approve"]);
  model.scripts["track-two"] = async (prompt) => {
    await gate.promise;
    return rest(prompt);
  };

  // Another project, whose line holds two live tickets throughout.
  const other = openDb(join(root, "other.sqlite"));
  const otherRepo = join(root, "other");
  const releases: (() => void)[] = [];
  try {
    const elsewhere = ["one", "two"].map((slug) => {
      const { orderId } = createOrder(other, {
        factory: "u", repo: otherRepo, slug, title: slug, goal: "Wait.", direct: true, definitionHash: "",
      });
      const ticket = joinLine(other, { orderId, repo: otherRepo, pid: process.pid });
      releases.push(() => removeTicket(other, ticket));
      return orderId;
    });
    const snapshot = () => {
      const repos = withDb((db) => roster([...rosterRows(db), ...rosterRows(other)])).repos as any[];
      const here = repos.find((r) => r.repo === repo);
      const there = repos.find((r) => r.repo === otherRepo);
      assert.equal("features" in there, false);
      assert.deepEqual(elsewhere.map((id) => there.orders.find((o: any) => o.order === id).linePlace), [1, 2]);
      const order = (id: string) => here.orders.find((o: any) => o.order === id);
      return { order, feature: here.features.find((f: any) => f.order === `t/${landing}`) };
    };
    const landedOf = (slug: string) => orderOf(slug).merged_commit!.slice(0, 7);

    const releaseFirst = holdLine();
    releases.push(releaseFirst);
    const requestId = await enroll(
      "A tracked feature",
      [slice("s1", "track-one", []), slice("s2", "track-two", ["s1"])],
      "write tracked yes\nsf check test",
    );
    await until(() => orderOf("track-one").state === "merged", "the first slice to land");
    assert.deepEqual(snapshot().feature, {
      feature: requestId,
      title: "A tracked feature",
      order: `t/${landing}`,
      linePlace: null,
      landed: null,
      task: { n: 1, role: "tester-fixer", state: "waiting" },
      slices: [{ order: first, landed: landedOf("track-one") }, { order: second, landed: null }],
    });

    gate.resolve();
    await until(() => inLine() === 2, "the tester-fixer's test to wait");
    const testing = snapshot().feature;
    assert.deepEqual(testing.slices, [
      { order: first, landed: landedOf("track-one") },
      { order: second, landed: landedOf("track-two") },
    ]);
    assert.deepEqual([testing.task.state, testing.linePlace, testing.landed], ["running", 2, null]);

    releases.push(holdLine());
    const candidate = withDb((db) => lineTickets(db, repo)[2]!.orderId);
    releaseFirst();
    await until(() => {
      const { task, linePlace } = snapshot().feature;
      return task.state === "passed" && linePlace === 2;
    }, "the landing to wait");
    const waiting = snapshot();
    assert.equal(waiting.feature.landed, null);
    assert.equal(waiting.order(candidate).linePlace, 1);

    releases.at(-1)!();
    await merged(landing);
    const { feature, order } = snapshot();
    assert.deepEqual([feature.landed, feature.linePlace], [mainHead().slice(0, 7), null]);

    // The feature is beside the order rows, which stay as they were.
    for (const id of [first, second]) {
      assert.deepEqual(order(id).tasks.map((task: any) => task.role), ["implementer", "reviewer"]);
    }
    assert.deepEqual(order(`t/${landing}`).tasks.map((task: any) => task.role), ["tester-fixer"]);
    assert.deepEqual(order(candidate).tasks, []);
  } finally {
    gate.resolve();
    for (const release of releases) release();
    other.close();
  }
});
