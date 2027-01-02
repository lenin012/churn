// An owner gate (ADR 0083) with real hc, wt and git, a fake model and stub workers.
// First, because it sets the environment of the whole file.
import {
  CHURN_STATE_DIR, churn, git, HOME, makeRepo, repo, root as envRoot, TEST_LIMIT_MS, until, worker,
} from "../env.ts";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { statePaths } from "@churn/journal";
import {
  addInput, createOrder, type Db, holdOrder, openDb, settleEvent,
} from "../../src/db.ts";
import { fakeModel } from "../fake.ts";
import { foremanWorker } from "../foreman-factory.ts";
import { mergeRow, orderState, waking } from "../wait-state.ts";

const failing = join(envRoot, "fail");
/** `ui` has an owner gate, and `plain` is the same route without one. */
const lane = (id: string, judge: string, rest: string) => `    ${id}:
      goal: Change the ${id}.
      checks:
        ${id}-shot: { run: "true" }
      blueprint:
        worker: foreman
        start: { to: build }
        stages:
          build: { worker: implementer, prompt: Build it., x-churn: { checks: [${id}-shot] }, to: judge }
          judge:
            worker: reviewer
            prompt: Review.
${judge}${rest}`;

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
  merge:
    target: main
    policy: auto
  limits:
    attempts: 5
  checks:
    fixed: { run: "test ! -e ${failing}" }
  lanes:
${lane("ui", `            gates:
              look:
                prompt: Compare each screenshot with its mockup.
                outputs: ship, or redo with directions.
                x-churn: { openOn: [approve], answers: [ship, redo] }
`, `            to:
              - { stage: build, when: Changes., x-churn: { outcomes: [changes_requested, redo] } }
              - { stage: land, when: Shipped., x-churn: { outcomes: [ship] } }
          land: { worker: foreman, prompt: Land it., x-churn: { action: merge }, to: end }
`)}${lane("plain", "", `            to:
              - { stage: build, when: Changes., x-churn: { outcomes: [changes_requested] } }
              - { stage: end, when: Approved., x-churn: { outcomes: [approve] } }
`)}blueprint:
  worker: foreman
  start: { to: work }
  stages:
    work: { worker: implementer, prompt: Do the work., x-churn: { checks: [fixed] }, to: end }
`,
  ".factory/workers/foreman/worker.md": foremanWorker,
  ".factory/workers/implementer/worker.md": worker("custom"),
  ".factory/workers/reviewer/worker.md": worker("review"),
  "mockup.png": "mock\n",
});
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
const options = { timeout: TEST_LIMIT_MS };
const paths = statePaths(process.env, "t");

function using<T>(run: (db: Db) => T): T {
  mkdirSync(join(paths.db, ".."), { recursive: true });
  const db = openDb(paths.db);
  try {
    return run(db);
  } finally {
    db.close();
  }
}
const rows = (sql: string, ...values: string[]) =>
  using((db) => db.prepare(sql).all(...values).map((row) => ({ ...row }) as Record<string, any>));
const codes = (slug: string) =>
  rows("SELECT code FROM owner_gates WHERE order_id = ? ORDER BY rowid", `t/${slug}`).map((row) => row.code as string);
const settled = (slug: string) =>
  until(
    () => orderState(`t/${slug}`) !== "open" && !mergeRow(`t/${slug}`) && !waking(`t/${slug}`),
    `${slug} to come to rest`,
  );

const shot = (slug: string) => join(paths.order(slug), "evidence", "home.png");

/** A foreman that runs a worker, then a review, and again after the owner's revision. */
function script(slug: string, atApproval: "merge" | "nothing" = "nothing") {
  let tasks = 0;
  const run = (role: string, lines: string) => {
    const brief = `# ${role}\n\nstub:\n${lines}\n`;
    return [["add_task", { role, brief }], ["start_attempt", { task: ++tasks }]] as [string, object][];
  };
  const build = () => run("implementer", `write screen-${slug}-${tasks} yes\nsay Built.\\nCOMMIT: feat: add screen\\nOUTCOME: done`);
  model.scripts[slug] = (prompt) => {
    if (prompt.includes("a new work order") || prompt.includes('the owner answered "redo"')) return build();
    if (prompt.includes("(implementer) ended.")) return run("reviewer", "say Fine.\\nOUTCOME: approve");
    if (prompt.includes("(reviewer) ended.") && atApproval === "merge") return [["merge", {}]];
    return [];
  };
}

/** Writes the evidence, runs the order to the end of its review, and waits until it rests. */
async function reviewed(slug: string, named = "ui", atApproval?: "merge") {
  mkdirSync(join(shot(slug), ".."), { recursive: true });
  writeFileSync(shot(slug), "shot\n");
  writeFileSync(join(shot(slug), "..", "manifest.json"),
    JSON.stringify({ items: [{ name: "Home", file: "home.png", reference: "mockup.png" }] }));
  script(slug, atApproval);
  using((db) =>
    createOrder(db, {
      factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h", lane: named,
    }));
  assert.equal(churn(["wake", `t/${slug}`]).status, 0);
  await settled(slug);
}

function say(slug: string, text: string, env?: Record<string, string>) {
  const file = join(envRoot, "reply.txt");
  writeFileSync(file, text);
  return churn(["say", `t/${slug}`, "--text-file", file], env);
}

/** Approves without the wake that would merge. */
const approveOnly = (slug: string) =>
  using((db) => settleEvent(db, addInput(db, `t/${slug}`, `ship ${codes(slug).at(-1)}`)));

function commitIn(dir: string, file: string, text: string) {
  writeFileSync(join(dir, file), text);
  git(dir, "add", file);
  git(dir, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
    "commit", "-q", "-m", file);
}

async function merge(slug: string) {
  const result = churn(["merge", `t/${slug}`]);
  assert.equal(result.status, 0, result.stderr);
  await settled(slug);
  return orderState(`t/${slug}`);
}

const whyFailed = (slug: string) =>
  JSON.parse(rows("SELECT payload FROM events WHERE order_id = ? AND kind = 'merge_failed' ORDER BY rowid DESC",
    `t/${slug}`)[0]!.payload).why as string;

test("under a manual policy an approval leaves the owner's merge, which names the commit", options, async () => {
  await reviewed("manual");
  const file = join(repo, ".factory/factory.yaml");
  const factory = readFileSync(file, "utf8");
  writeFileSync(file, factory.replace("policy: auto", "policy: manual"));
  try {
    const reply = `ship ${codes("manual")[0]}`;
    assert.equal(say("manual", reply, { CHURN_DRIVER: "1" }).status, 0);
    await settled("manual");
    const given = rows("SELECT payload FROM events WHERE order_id = 't/manual' AND kind = 'input'")
      .map((row) => JSON.parse(row.payload)).find((payload) => payload.text === reply);
    assert.equal(given.answer, "ship");
    assert.equal(given.carriedBy, "driver");
    assert.ok(!("say" in given));
    const shown = JSON.parse(churn(["roster", "--json"]).stdout).repos[0].orders
      .find((o: { slug: string }) => o.slug === "manual");
    assert.deepEqual(shown.ownerAction, { kind: "merge", protectedPaths: [] });
    const head = git(repo, "rev-parse", "churn/manual").slice(0, 7);
    assert.ok(shown.reason.includes(`Read the change at commit \`${head}\` with `), shown.reason);
  } finally {
    writeFileSync(file, factory);
  }
});

test("changed evidence, mockup or commits stop the landing, and a clean rebase does not", options, async () => {
  await reviewed("edited");
  approveOnly("edited");
  const worktree = `${repo}.churn-edited`;
  const target = () => git(repo, "rev-parse", "main");

  writeFileSync(shot("edited"), "another shot\n");
  let before = target();
  assert.equal(await merge("edited"), "blocked");
  assert.match(whyFailed("edited"), /evidence or a mockup/);
  assert.equal(target(), before);
  writeFileSync(shot("edited"), "shot\n");

  commitIn(repo, "mockup.png", "another mock\n");
  before = target();
  assert.equal(await merge("edited"), "blocked");
  assert.match(whyFailed("edited"), /evidence or a mockup/);
  assert.equal(target(), before);
  commitIn(repo, "mockup.png", "mock\n");

  commitIn(worktree, "more", "unseen\n");
  before = target();
  assert.equal(await merge("edited"), "blocked");
  assert.match(whyFailed("edited"), /not the one approved/);
  assert.equal(target(), before);
  git(worktree, "reset", "-q", "--hard", "HEAD~1");

  commitIn(repo, "elsewhere", "moved\n");
  assert.equal(await merge("edited"), "merged");
});

test("a hold set after the approval defers the merge", options, async () => {
  await reviewed("held");
  using((db) => {
    addInput(db, "t/held", `ship ${codes("held")[0]}`);
    holdOrder(db, "t/held", "owner");
  });
  const target = git(repo, "rev-parse", "main");
  assert.equal(churn(["wake", "t/held"]).status, 0);
  await until(() => !waking("t/held"), "the held wake to end");
  assert.equal(git(repo, "rev-parse", "main"), target);
  assert.equal(mergeRow("t/held"), undefined);

  assert.equal(churn(["release", "t/held"]).status, 0);
  await until(() => orderState("t/held") === "merged", "the merge after the release");
  await settled("held");
});


