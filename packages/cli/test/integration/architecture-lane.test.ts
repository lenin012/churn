// This repository's lane `architecture`: what it declares, then its blueprint and prompts in a test factory with stub
// workers. First the curator tests' repository, which sets the environment of the whole file.
import { clean, handIn, proposing, rows, settled, submit } from "../curate-env.ts";
import { CHURN_STATE_DIR, git, HOME, repo, root, TEST_LIMIT_MS, until, worker } from "../env.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { directorySource, loadDefinition } from "@churn/definition";
import { type Call, fakeModel } from "../fake.ts";
import { mergeRow, orderState, waking } from "../wait-state.ts";

const source = fileURLToPath(new URL("../../../..", import.meta.url));
const real = (file: string) => readFileSync(join(source, ".factory", file), "utf8");
const stages = ["assess", "plan", "implement", "review"];
const roles = ["architect", "planner", "implementer", "reviewer"];
const prompt = (stage: string) => real(`stages/architecture-${stage}.md`);

const failing = join(root, "fail");
const lane = /^    architecture:\n[\s\S]*?(?=^    \S|^\S)/m.exec(real("factory.yaml"))![0];
const factory = readFileSync(join(repo, ".factory/factory.yaml"), "utf8")
  .replace("    target: main\n", "    target: main\n    policy: auto\n")
  .replace(/fixed: \{ run: .*\}/, () => `fixed: { run: ${JSON.stringify(`test ! -e ${failing}`)} }\n    typecheck: { run: "true" }\n    unit: { run: "true" }`)
  .replace("checks: [fixed]", "checks: [fixed, typecheck, unit]")
  .replace("\nblueprint:\n", () => `\n  lanes:\n${lane}blueprint:\n`);
for (const [name, text] of Object.entries({
  ".factory/factory.yaml": factory,
  ...Object.fromEntries(stages.map((stage) => [`.factory/stages/architecture-${stage}.md`, prompt(stage)])),
  ".factory/workers/architect/worker.md": worker("spec"),
  ".factory/workers/implementer/worker.md": worker("implement"),
  ".factory/workers/reviewer/worker.md": worker("review"),
})) {
  mkdirSync(dirname(join(repo, name)), { recursive: true });
  writeFileSync(join(repo, name), text);
}
git(repo, "add", ".factory");
git(repo, "commit", "-q", "-m", "the architecture lane");

const model = await fakeModel(CHURN_STATE_DIR!, HOME!);

const findings = "1. src/a.ts:1, gain high, cost low: fix now.\\n2. src/a.ts:1, gain low, cost high: follow-up.";
const report = "Fixed now: 1. Follow-up, not submitted: make the answer configurable.";
const done = (words: string) => `# Work\n\nstub:\nsay ${words}\\nOUTCOME: done\n`;

/** Hands in an architecture draft, whose foreman takes the lane's stages in turn and then asks to merge. */
async function handedIn(title: string) {
  const slug = title.toLowerCase().replaceAll(" ", "-");
  const path = `docs/architecture/${slug}.md`;
  const tasks = [
    done(findings),
    done("1. Write the report."),
    `# Work\n\nstub:\nwrite ${path} ${findings.replace("\\n", " ")} ${report}\nsay Wrote the report.\\nCOMMIT: docs: write architecture report\\nOUTCOME: done\n`,
    "# Work\n\nstub:\nsay Fine.\\nOUTCOME: approve\n",
  ];
  const next = (n: number): Call[] => [["add_task", { role: roles[n], brief: tasks[n] }], ["start_attempt", { task: n + 1 }]];
  model.scripts[slug] = (seen) => {
    if (seen.includes("a new work order")) return next(0);
    const ended = new RegExp(`\\nEvent: attempt ${slug}/(\\w+)/`).exec(seen)?.[1];
    if (!ended) return [];
    return ended === "reviewer" ? [["merge", {}]] : next(roles.indexOf(ended) + 1);
  };

  const orders = rows("SELECT 1 FROM orders").length;
  const id = submit(proposing({ ...clean, title, lane: "architecture", lane_reason: "It assesses an area." }));
  assert.equal((await settled(id)).state, "drafted");
  assert.equal(rows("SELECT 1 FROM orders").length, orders);
  assert.deepEqual(rows("SELECT 1 FROM attempts WHERE order_id = ?", `t/${slug}`), []);
  assert.deepEqual(model.prompts[slug], undefined);

  const [made] = handIn(id);
  assert.equal(made!.slug, slug);
  await until(
    () => orderState(`t/${slug}`) !== "open" && !mergeRow(`t/${slug}`) && !waking(`t/${slug}`),
    `${slug} to end`,
  );
  return { slug, path };
}

const options = { timeout: TEST_LIMIT_MS };

test("this repository declares the architecture lane beside its own blueprint", async () => {
  // Asking wt for the default branch would write to this repository's git config.
  const loaded = await loadDefinition({ ...directorySource(source), defaultBranch: undefined });
  assert.deepEqual(loaded.problems, []);
  assert.ok(loaded.ok);
  const declared = loaded.definition.lanes!.architecture!;
  assert.equal(declared.start, "assess");
  assert.deepEqual(
    Object.values(declared.stages).map((stage) => [stage.name, stage.role, stage.action, stage.checks, stage.gate]),
    [
      ["assess", "architect", "work", [], undefined],
      ["plan", "planner", "work", [], undefined],
      ["implement", "implementer", "work", ["typecheck", "unit"], undefined],
      ["review", "reviewer", "work", [], undefined],
      ["merge", "foreman", "merge", [], undefined],
    ],
  );
  assert.deepEqual(Object.keys(declared.checks), Object.keys(loaded.definition.checks));
  assert.deepEqual(Object.keys(loaded.definition.stages), ["plan", "implement", "spike", "review", "finish", "merge"]);
  const { kind, permissions } = loaded.definition.roles.architect!;
  assert.deepEqual([kind, permissions.access, permissions.unlisted], ["spec", "read", "deny"]);
});

test("a handed in draft takes the lane's stages in turn and lands its report", options, async () => {
  const { slug, path } = await handedIn("Assess the driver");
  assert.equal(orderState(`t/${slug}`), "merged");

  const attempts = rows("SELECT attempt_id, run_dir FROM attempts WHERE order_id = ? ORDER BY rowid", `t/${slug}`);
  assert.deepEqual(attempts.map((attempt) => attempt.attempt_id), roles.map((role) => `${slug}/${role}/1`));
  const results = attempts.map((attempt) => join(attempt.run_dir, "attempt-result.json"));
  attempts.forEach((attempt, i) => {
    const brief = readFileSync(join(attempt.run_dir, "brief.md"), "utf8");
    assert.ok(brief.includes(`Stage: ${stages[i]}\n\n${prompt(stages[i]!).trim()}`), brief);
    stages.slice(0, i).forEach((earlier, j) => {
      assert.ok(brief.includes(`### ${earlier}\n\nFull result: ${results[j]}`), brief);
    });
    if (i > 0) assert.ok(brief.includes("gain high, cost low: fix now."), brief);
  });

  const landed = git(repo, "show", `main:${path}`);
  assert.match(landed, /src\/a\.ts:1, gain high, cost low: fix now\./);
  assert.match(landed, /Follow-up, not submitted: make the answer configurable\./);
  assert.equal(rows("SELECT 1 FROM requests").length, 1);
});

test("a failing factory-wide check stops the landing", options, async () => {
  const target = git(repo, "rev-parse", "main");
  writeFileSync(failing, "");
  try {
    const { slug, path } = await handedIn("Assess the journal");
    assert.equal(orderState(`t/${slug}`), "blocked");
    assert.ok(rows("SELECT 1 FROM events WHERE order_id = ? AND kind = 'merge_failed'", `t/${slug}`).length);
    assert.equal(git(repo, "rev-parse", "main"), target);
    assert.equal(existsSync(join(repo, path)), false);
  } finally {
    rmSync(failing);
  }
});
