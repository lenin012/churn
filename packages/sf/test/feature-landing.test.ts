// A whole feature from hand-in to the default branch: the real pi against a fake model, which only answers the foreman.
import { git, HOME, makeRepo, PROJECT_STATE_DIR, repo, root, SF_STATE_DIR, TEST_LIMIT_MS, until, worker } from "./env.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { handInDraft } from "../src/curate.ts";
import { addAnswer, createRequest, finishRequest, joinLine, lineTickets, openDb, removeTicket } from "../src/db.ts";
import type { FeatureDraft } from "../src/draft.ts";
import { pathsOfRequest } from "../src/state.ts";
import { type Call, fakeModel, withoutPi } from "./fake.ts";
import { foremanWorker } from "./foreman-factory.ts";

const ledger = join(root, "ledger");
/** A check that records its start and end. It takes a while, so that two that overlap show it. */
const logged = (name: string, extra = "") => {
  const line = (edge: string) => `echo "${edge} ${name} $(git branch --show-current) $(git rev-parse HEAD)" >> ${ledger}`;
  return `{ run: '${line("start")}; sleep 1; ${line("end")}'${extra} }`;
};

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
  merge:
    target: main
    policy: auto
  limits:
    workers: 4
  checks:
    install: ${logged("install", ", workerDefault: false")}
    typecheck: ${logged("typecheck")}
    test: ${logged("test")}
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
      x-sf: { checks: [typecheck, test] }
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
const ledgerLines = () =>
  readFileSync(ledger, "utf8").trim().split("\n").map((line) => {
    const [edge, check, branch, commit] = line.split(" ") as [string, string, string, string];
    return { edge, check, branch, commit };
  });

const slice = (id: string, title: string, after: string[]): FeatureDraft["slices"][number] => ({
  id, title, kind: "feat", change: `Change ${title}.`, outcome: `${title} holds.`,
  proof: { check: "inspect", where: title, shows: `${title} is written.` }, touches: [], adds: [], after,
});

/**
 * Hands in a feature after a question. The owner's stored answer reaches the tester-fixer's brief, so it carries that
 * worker's stub script.
 */
async function enroll(title: string, slices: FeatureDraft["slices"], script: string) {
  const feature: FeatureDraft = {
    title,
    need: `${title} is missing.`,
    evidence: [],
    decisions: { follows: ["0032"], needs_adr: null },
    assumptions: [],
    decided: [{ field: "need", text: "The first." }],
    slices,
  };
  const db = openDb(database);
  try {
    const requestId = createRequest(db, { repo, text: "Add a feature." });
    finishRequest(db, requestId, {
      kind: "questions",
      questions: [{ field: "need", question: "Which one?", options: ["a", "b"], default: "a", blocks: true }],
    });
    addAnswer(db, requestId, `The first.\n\nstub tester-fixer/1:\n${script}\nsay Verified.\\nOUTCOME: done`);
    finishRequest(db, requestId, { kind: "feature", feature });
    await handInDraft(pathsOfRequest(requestId), db, requestId);
    return requestId;
  } finally {
    db.close();
  }
}

/** A foreman that has a slice implemented and reviewed until a review approves it, and then merges it. */
function deliver(slug: string, verdicts: string[]) {
  let tasks = 0;
  const run = (role: string, script: string): Call[] => [
    ["add_task", { role, brief: `Do it.\n\nstub:\n${script}` }],
    ["start_attempt", { task: ++tasks }],
  ];
  // The implementer and the reviewer ask for checks and tests, and get at most the typecheck.
  const implement = (text: string) =>
    run("implementer", `write ${slug} ${text}\nsf check test\nsf check\nsay Did it.\\nOUTCOME: done`);
  return (prompt: string): Call[] => {
    if (prompt.includes("a new work order")) return implement("yes");
    if (prompt.includes("The review approved the change.")) return [["merge", {}]];
    if (prompt.includes("(implementer) ended.")) {
      return run("reviewer", `sf check test\nsay OUTCOME: ${verdicts.shift()}`);
    }
    return prompt.includes("(reviewer) ended.") ? implement("fixed") : [];
  };
}

const merged = async (slug: string) => {
  await until(() => orderOf(slug).state !== "open", `${slug} to settle`);
  assert.equal(orderOf(slug).state, "merged", orderOf(slug).reason);
  await until(() => !rows("SELECT * FROM merges").length, "the merges to end");
};

test("slices land on the feature branch, and the proved whole feature lands on main", options, async () => {
  const landing = "land-a-proved-feature";
  model.scripts["proof-one"] = deliver("proof-one", ["changes_requested", "approve"]);
  model.scripts["proof-two"] = deliver("proof-two", ["approve"]);
  const main = git(repo, "rev-parse", "main");
  let beforeLanding: string | undefined;
  let moved: string | undefined;
  // Main moves after the tester-fixer ends, so that the merge has to rebase.
  model.scripts[landing] = (prompt) => {
    if (!prompt.includes("(tester-fixer) ended.")) return [];
    beforeLanding = git(repo, "rev-parse", "main");
    writeFileSync(join(repo, "moved"), "yes\n");
    git(repo, "add", "moved");
    git(repo, "commit", "-q", "-m", "main moves");
    moved = git(repo, "rev-parse", "main");
    return [["merge", {}]];
  };
  const slices = [slice("s1", "proof-one", []), slice("s2", "proof-two", ["s1"])];
  const requestId = await enroll("A proved feature", slices, "write verified yes");
  await merged(landing);

  assert.equal(beforeLanding, main);
  for (const slug of ["proof-one", "proof-two"]) assert.equal(orderOf(slug).state, "merged");
  assert.deepEqual(
    attemptsOf("proof-one").map(({ role }) => role),
    ["implementer", "reviewer", "implementer", "reviewer"],
  );
  const briefOf = (attemptId: string) =>
    readFileSync(join(pathsOfRequest(requestId).attempt(attemptId), "brief.md"), "utf8");
  assert.match(briefOf(attemptsOf("proof-one")[3]!.attempt_id!), /^\+fixed$/m);

  const handoffs = attemptsOf(landing);
  assert.deepEqual(handoffs.map(({ role }) => role), ["tester-fixer"]);
  const brief = briefOf(handoffs[0]!.attempt_id!);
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
  assert.equal(git(repo, "rev-parse", "main"), candidate);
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
  for (const slug of landings) {
    model.scripts[slug] = (prompt) => (prompt.includes("(tester-fixer) ended.") ? [["merge", {}]] : []);
  }
  writeFileSync(ledger, "");
  // Holds the line until the diagnostic and a landing wait in it together.
  const ahead = withDb((db) => joinLine(db, { orderId: "t/ahead", repo, pid: process.pid }));
  try {
    await enroll("A diagnosed feature", [slice("s1", "queue-one", [])], "write diagnosed yes\nsf check test");
    await enroll("A plain feature", [slice("s1", "queue-two", [])], "write plain yes");
    await until(() => withDb((db) => lineTickets(db, repo).length === 3), "the diagnostic and a landing to wait");
    assert.deepEqual(ledgerLines().filter(({ check }) => check !== "typecheck"), []);
  } finally {
    withDb((db) => removeTicket(db, ahead));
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
