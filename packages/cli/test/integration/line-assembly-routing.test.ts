// How factory work is routed: Hand in alone makes it, and only the owner lands it. The curator tests' repository with the
// `line-assembly` lane, the foreman's stand-in and stub workers.
import { blocked, clean, model, orderCount, rows, sliced } from "../curate-env.ts";
import {
  churn, configure, git, PROJECT_STATE_DIR, repo, root, TEST_LIMIT_MS, until, worker,
} from "../env.ts";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { createRequest, finishRequest, openDb } from "../../src/db.ts";
import type { OrderDraft } from "../../src/draft.ts";
import type { CuratorResult } from "../../src/curator.ts";
import { withPreview } from "../../src/lane-authoring.ts";
import { type Call } from "../fake.ts";
import { pending, waking } from "../wait-state.ts";

const lane = (definition: string) => `  lanes:
    line-assembly:
      goal: Change the factory.
      checks:
        typecheck: { run: "true" }
        definition: { run: ${definition} }
      blueprint:
        worker: foreman
        start: { to: assembly-plan }
        stages:
          assembly-plan: { worker: planner, prompt: Plan., to: assembly-implement }
          assembly-implement:
            worker: implementer
            prompt: Change.
            x-churn: { checks: [typecheck, definition] }
            to: assembly-review
          assembly-review:
            worker: reviewer
            prompt: Review.
            to:
              - stage: assembly-implement
                when: Changes.
                x-churn: { outcomes: [changes_requested] }
              - stage: end
                when: Approved.
                x-churn: { outcomes: [approve] }
`;

const factoryFile = join(repo, ".factory/factory.yaml");
// Under the automatic policy, and with `.factory/` unprotected, only the lane keeps the foreman from merging.
const base = readFileSync(factoryFile, "utf8").replace("    target: main\n", "    target: main\n    policy: auto\n");
const withLane = (definition: string) => base.replace("\nblueprint:\n", () => `\n${lane(definition)}blueprint:\n`);
const canonical = withLane("churn validate-definition");

const commit = (files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), text);
  }
  git(repo, "add", ".");
  git(repo, "commit", "-q", "--allow-empty", "-m", "factory");
};
commit({
  ".factory/factory.yaml": canonical,
  ".factory/workers/implementer/worker.md": worker("implement"),
  ".factory/workers/reviewer/worker.md": worker("review"),
  // The factory-wide check passes without a change of the code.
  fixed: "yes\n",
});

const factoryOrder = (title: string, change: Partial<OrderDraft> = {}): OrderDraft => ({
  ...clean, title, lane: "line-assembly", lane_reason: "It changes the factory.",
  scope: { change: [".factory/factory.yaml"], add: [".factory/notes.md"], leave: [] }, ...change,
});

/** A drafted request, without a curator run. */
function drafted(result: CuratorResult): string {
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  const id = createRequest(db, { repo, text: "factory work" });
  finishRequest(db, id, result);
  db.close();
  return id;
}
const handIn = (result: CuratorResult) => churn(["curate", "hand-in", drafted(result)]);

const orderRow = (slug: string) => rows("SELECT state, reason, lane FROM orders WHERE slug = ?", slug)[0];
const done = "say Done.\\nOUTCOME: done";
const task = (role: string, script: string): Call => ["add_task", { role, brief: `Do it.\n\nstub:\n${script}` }];
const start = (n: number): Call => ["start_attempt", { task: n }];

/** Hands in the order, whose implementer runs `script`, and waits until its approval leaves it in `state`. */
async function run(title: string, script: string, state: "blocked" | "merged") {
  const slug = title.toLowerCase().replaceAll(" ", "-");
  const steps: Record<string, Call[]> = {
    new: [task("planner", done), task("implementer", script.includes(".churn-home/")
      ? `${script}\n${done}` : `${script}\nsay Done.\\nCOMMIT: feat: ${title.toLowerCase()}\\nOUTCOME: done`), start(1)],
    "planner/1": [start(2)],
    "implementer/1": [task("reviewer", "say Right.\\nOUTCOME: approve"), start(3)],
    "reviewer/1": [["merge", {}]],
  };
  model.scripts[slug] = (prompt) => steps[/Event: attempt [\w-]+\/([\w-]+\/\d+) of/.exec(prompt)?.[1] ?? "new"] ?? [];
  const result = handIn({ kind: "order", order: factoryOrder(title) });
  assert.equal(result.status, 0, result.stderr);
  await until(
    () => rows("SELECT 1 FROM attempts WHERE attempt_id = ?", `${slug}/reviewer/1`).length > 0 &&
      orderRow(slug).state === state && !pending(`t/${slug}`) && !waking(`t/${slug}`) && !rows("SELECT 1 FROM merges").length,
    `${slug} to be ${state}`,
  );
  return { slug, order: `t/${slug}` };
}

/** The owner's merge, which runs detached: waits until it has ended. */
async function ownerMerges(slug: string) {
  const asked = churn(["merge", `t/${slug}`]);
  assert.equal(asked.status, 0, asked.stderr);
  await until(() => !waking(`t/${slug}`) && !rows("SELECT 1 FROM merges").length, `the merge of ${slug} to end`);
  return orderRow(slug);
}

const options = { timeout: TEST_LIMIT_MS };

test("a change of .factory/ stops after its review for the owner, whose merge proves the definition", options, async () => {
  const before = git(repo, "rev-parse", "main");
  const { slug, order } = await run("Change a note", "write .factory/notes.md new", "blocked");
  assert.equal(orderRow(slug).lane, "line-assembly");
  assert.match(orderRow(slug).reason, /changes the factory definition in lane "line-assembly"; only the owner merges it/);
  assert.equal(git(repo, "rev-parse", "main"), before);

  const merged = await ownerMerges(slug);
  assert.equal(merged.state, "merged", merged.reason);
  assert.equal(readFileSync(join(repo, ".factory/notes.md"), "utf8").trim(), "new");
  assert.deepEqual(
    rows("SELECT passed, commit_sha FROM proofs WHERE order_id = ? AND name = 'definition'", order),
    [{ passed: 1, commit_sha: git(repo, "rev-parse", "main") }],
  );
});

test("a change of the product is refused, also at the owner's merge", options, async () => {
  const before = git(repo, "rev-parse", "main");
  const { slug } = await run("Change the product", "write .factory/notes.md other\nwrite product.txt x", "blocked");
  const refused = await ownerMerges(slug);
  assert.equal(refused.state, "blocked");
  assert.match(refused.reason, /changes only \.factory\/, and this also changes product\.txt/);
  assert.equal(git(repo, "rev-parse", "main"), before);
});

test("a feature, a spike, product scope and direct work make no order", () => {
  const before = orderCount();
  const scope = { change: [".factory/factory.yaml"], add: ["src/new.ts"], leave: [] };
  for (const [result, message] of [
    [
      { kind: "feature", feature: { ...sliced, lane: "line-assembly", lane_reason: "It changes the factory." } },
      /drafts a feature/,
    ],
    [{ kind: "order", order: factoryOrder("Spike it", { kind: "spike" }) }, /drafts a spike/],
    [{ kind: "order", order: factoryOrder("Product scope", { scope }) }, /names src\/new\.ts in its scope/],
  ] as [CuratorResult, RegExp][]) {
    const refused = handIn(result);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, message);
  }
  const goal = join(root, "goal.md");
  writeFileSync(goal, "A goal.\n");
  for (const args of [
    ["order", "--title", "Direct", "--goal-file", goal],
    ["start", "implementer", "--brief", goal, "--order", "direct"],
  ]) {
    const refused = churn([...args, "--lane", "line-assembly"]);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /takes work only from Hand in: ask for it with `churn curate new`/);
  }
  assert.equal(orderCount(), before);
});

test("a structured lane definition is still handed in without a lane", async () => {
  const lane_definition = {
    operation: "add" as const, lane: "release", goal: "Release it.", stages: [], new_roles: [], checks: [], approvals: [],
  };
  const scope = { change: [".factory/factory.yaml"], add: [], leave: [] };
  const result = handIn({ kind: "order", order: withPreview({ ...clean, title: "Add a lane", scope, lane_definition }, []) });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(orderRow("add-a-lane").lane, null);
  await blocked("add-a-lane");
});

test("with a home, Hand in makes a reviewed patch, which is offered after its review", options, async () => {
  const home = join(root, "home");
  git(root, "clone", "-q", repo, home);
  const approved = git(home, "rev-parse", "HEAD");
  configure(`factories:\n  - path: ${repo}\n    home: { path: ${home}, commit: "${approved}" }\n`);
  try {
    const { slug, order } = await run("Change a home note", "write .churn-home/.factory/notes.md homed", "merged");
    assert.equal(orderRow(slug).lane, "line-assembly");
    const [patch] = rows("SELECT reviewed, patch_path FROM home_patches WHERE order_id = ?", order);
    assert.equal(patch.reviewed, 1);
    assert.match(readFileSync(patch.patch_path, "utf8"), /\n\+homed\n/);
    assert.equal(git(home, "rev-parse", "HEAD"), approved);
  } finally {
    configure();
  }
});

// Last, because it takes the canonical check from the lane.
test("a lane that only has the name takes work as any other", async () => {
  commit({ ".factory/factory.yaml": withLane('"true"') });
  const goal = join(root, "own.md");
  writeFileSync(goal, "A goal.\n");
  const direct = churn(["order", "--title", "Own lane", "--goal-file", goal, "--lane", "line-assembly"]);
  assert.equal(direct.status, 0, direct.stderr);
  await blocked("own-lane");

  const scope = { change: ["src/a.ts"], add: [], leave: [] };
  const result = handIn({ kind: "order", order: factoryOrder("Own product", { scope }) });
  assert.equal(result.status, 0, result.stderr);
  await blocked("own-product");
});
