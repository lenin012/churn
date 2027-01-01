// The shared repository, fake model and helpers of the feature landing tests, isolated per test process.
import { git, HOME, makeRepo, PROJECT_STATE_DIR, repo, root, CHURN_STATE_DIR, TEST_LIMIT_MS, until, worker } from "./env.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { handInDraft } from "../src/curate.ts";
import {
  addAnswer, createOrder, createRequest, finishRequest, joinLine, lineTickets, openDb, removeTicket,
} from "../src/db.ts";
import type { FeatureDraft } from "../src/draft.ts";
import { pathsOfRequest } from "../src/state.ts";
import { type Call, fakeModel } from "./fake.ts";
import { foremanWorker } from "./foreman-factory.ts";

export const ledger = join(root, "ledger");
/** A check waits between its two records while this file exists, which it normally does not. */
export const held = join(root, "held");
/** A check that records its start and end. */
const logged = (name: string, extra = "", then = "") => {
  const line = (edge: string) => `echo "${edge} ${name} $(git branch --show-current) $(git rev-parse HEAD)" >> ${ledger}`;
  return `{ run: '${line("start")}; while test -e ${held}; do sleep 0.1; done; ${line("end")}${then}'${extra} }`;
};
// The test check fails while a file `need-X` has no `X` beside it, and once for the file `flaky` outside the repository.
export const flaky = join(root, "flaky");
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
x-churn:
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
      x-churn: { checks: [typecheck] }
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
    finish:
      worker: tester-fixer
      prompt: Verify.
      x-churn: { checks: [install, typecheck, test] }
      to: end
`,
  ".factory/workers/foreman/worker.md": foremanWorker,
  ".factory/workers/planner/worker.md": worker("spec"),
  ".factory/workers/implementer/worker.md": worker("implement"),
  ".factory/workers/reviewer/worker.md": worker("review"),
  ".factory/workers/tester-fixer/worker.md": worker("verify"),
});
export const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
export const options = { timeout: TEST_LIMIT_MS };
const database = join(PROJECT_STATE_DIR, "churn.sqlite");

export function withDb<T>(use: (db: ReturnType<typeof openDb>) => T): T {
  const db = openDb(database);
  try {
    return use(db);
  } finally {
    db.close();
  }
}
export const rows = (sql: string) => withDb((db) => db.prepare(sql).all().map((row) => ({ ...row }) as Record<string, string>));
export const orderOf = (slug: string) => rows(`SELECT state, reason, merged_commit FROM orders WHERE order_id = 't/${slug}'`)[0]!;
export const attemptsOf = (slug: string) =>
  rows(`SELECT attempt_id, role FROM attempts JOIN tasks USING (task_id) WHERE attempts.order_id = 't/${slug}'
    ORDER BY attempts.rowid`);
export const rolesOf = (slug: string) => attemptsOf(slug).map(({ role }) => role);
export const briefOf = (attemptId: string) =>
  readFileSync(join(rows(`SELECT run_dir FROM attempts WHERE attempt_id = '${attemptId}'`)[0]!.run_dir!, "brief.md"), "utf8");
export const mergeFailures = (slug: string) =>
  rows(`SELECT payload FROM events WHERE order_id = 't/${slug}' AND kind = 'merge_failed' ORDER BY rowid`)
    .map(({ payload }) => JSON.parse(payload!));
export const testProofs = (slug: string) =>
  rows(`SELECT commit_sha, passed FROM proofs WHERE order_id = 't/${slug}' AND name = 'test'
    AND instr(log_path, '/merge/') ORDER BY rowid`);
export const ledgerLines = () =>
  readFileSync(ledger, "utf8").trim().split("\n").map((line) => {
    const [edge, check, branch, commit] = line.split(" ") as [string, string, string, string];
    return { edge, check, branch, commit };
  });

export const mainHead = () => git(repo, "rev-parse", "main");

export function commitOnMain(file: string, text = "yes") {
  writeFileSync(join(repo, file), `${text}\n`);
  git(repo, "add", file);
  git(repo, "commit", "-q", "-m", `main: ${file}`);
  return mainHead();
}

/** Makes the test check fail on every commit of main that lacks `file`, while `run` runs. */
export async function needing(file: string, run: (main: string) => Promise<void>) {
  try {
    await run(commitOnMain(`need-${file}`));
  } finally {
    git(repo, "rm", "-q", `need-${file}`);
    git(repo, "commit", "-q", "-m", `no need of ${file}`);
  }
}

export const inLine = () => withDb((db) => lineTickets(db, repo).length);

/** Takes the first place in the repository's line, so that every merge and diagnostic waits until it is released. */
export function holdLine() {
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

// A spike, so that the feature keeps its slice orders and landing order, as one handed in before ADR 0063 did.
export const slice = (id: string, title: string, after: string[]): FeatureDraft["slices"][number] => ({
  id, title, kind: "spike", change: `Change ${title}.`, outcome: `${title} holds.`,
  proof: { check: "inspect", where: title, shows: `${title} is written.` }, touches: [], adds: [], after,
});

/**
 * Hands in a feature after a question. The owner's stored answer reaches the tester-fixer's brief, so it carries that
 * worker's stub scripts, one for each of its attempts.
 */
export async function enroll(title: string, slices: FeatureDraft["slices"], ...scripts: string[]) {
  const feature: FeatureDraft = {
    title,
    need: `${title} is missing.`,
    evidence: [],
    decisions: { follows: ["0032"], needs_adr: null },
    assumptions: [],
    decided: [{ field: "need", text: "The first." }],
    slices,
  };
  const stubs = scripts.map((script, i) => `stub tester-fixer/${i + 1}:\n${script}\nsay Verified.${script ? "\\nCOMMIT: fix: repair feature landing" : ""}\\nOUTCOME: done`);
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
export function repairing(failed: () => void = () => {}) {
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
export function deliver(slug: string, verdicts: string[], repair = "") {
  let tasks = 0;
  const run = (role: string, script: string): Call[] => [
    ["add_task", { role, brief: `Do it.\n\nstub:\n${script}` }],
    ["start_attempt", { task: ++tasks }],
  ];
  // The implementer and the reviewer ask for checks and tests, and get at most the typecheck.
  const implement = (text: string) =>
    run("implementer", `write ${slug} ${text}\nchurn check test\nchurn check\nsay Wrote ${slug} ${text}.\\nCOMMIT: feat: write ${slug} ${text}\\nOUTCOME: done`);
  const review = () => run("reviewer", `churn check test\nsay OUTCOME: ${verdicts.shift()}`);
  return (prompt: string): Call[] => {
    if (prompt.includes("a new work order")) return implement("yes");
    if (prompt.includes("The review approved the change.")) return [["merge", {}]];
    if (prompt.includes("(implementer) ended.")) return review();
    if (prompt.includes("Event: the merge failed")) return run("tester-fixer", `${repair}\nsay Repaired.\\nCOMMIT: fix: repair ${slug} landing\\nOUTCOME: done`);
    if (prompt.includes("(tester-fixer) ended.")) {
      return prompt.includes("and it still counts") ? [["merge", {}]] : review();
    }
    return prompt.includes("(reviewer) ended.") ? implement("fixed") : [];
  };
}

export const merged = async (slug: string) => {
  await until(() => orderOf(slug).state !== "open", `${slug} to settle`);
  assert.equal(orderOf(slug).state, "merged", orderOf(slug).reason);
  await until(() => !rows("SELECT * FROM merges").length, "the merges to end");
};

export const blocked = (slug: string) =>
  until(() => orderOf(slug).state === "blocked" && !rows("SELECT * FROM merges").length, `${slug} to be blocked`);
