import { churn, configure, git, makeRepo, repo, root, TEST_LIMIT_MS, worker } from "../env.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { statePaths } from "@churn/journal";
import { openDbForReading } from "../../src/db.ts";
import { foremanWorker } from "../foreman-factory.ts";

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
  checks:
    fixed: { run: "true" }
blueprint:
  worker: foreman
  start:
    to: work
  stages:
    work:
      worker: implementer
      prompt: Do the work.
      x-churn: { checks: [fixed] }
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
  ".factory/workers/foreman/worker.md": foremanWorker,
  ".factory/workers/implementer/worker.md":
    worker("implement", "harness:\n  type: claude-code\n  model: sonnet\nx-churn:\n  permissions:\n    access: write\n"),
  ".factory/workers/reviewer/worker.md": worker("review"),
});
configure(`factories:\n  - path: ${repo}\n`);

// Neither harness may start; a stand-in only says that it did.
const marker = join(root, "launched");
const stubs = join(root, "stubs");
mkdirSync(stubs);
for (const name of ["claude", "codex"]) writeFileSync(join(stubs, name), `#!/bin/sh\n: > '${marker}'\n`, { mode: 0o755 });
for (const name of Object.keys(process.env)) if (/^(ANTHROPIC|OPENAI|CODEX)_/.test(name)) delete process.env[name];
process.env.PATH = `${stubs}${delimiter}${process.env.PATH}`;

const frontmatter = "---\nname: candidate\ndescription: Tidies the café.\n---\n";
const first = { title: "Fix the thing", brief: "Fix the thing in this repository.", kind: "fits", checks: ["fixed"] };
const control = { title: "Leave it alone", brief: "Answer a question.", kind: "control", checks: [] };
const files = {
  "SKILL.md": `${frontmatter}\nKeep the change small.\n`,
  "evals/first.json": JSON.stringify(first),
  "evals/control.json": JSON.stringify(control),
};
const skill = join(root, "candidate");
mkdirSync(join(skill, "evals"), { recursive: true });
for (const [name, text] of Object.entries(files)) writeFileSync(join(skill, name), text);

const tokens = (text: string) => Math.ceil(Buffer.byteLength(text, "utf8") / 4);

test("churn skill-eval refuses to evaluate for anyone but the owner, by its own name", { timeout: TEST_LIMIT_MS }, () => {
  const refused = churn(["skill-eval", skill, "--repo", repo, "--yes"], { CHURN_DRIVER: "1" });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /`churn skill-eval` is the owner's/);
  assert.doesNotMatch(refused.stderr, /churn worker-harness/);
  assert.equal(existsSync(marker), false);
});

test("churn skill-eval previews without a worker, and reconcile keeps an interrupted checkout", { timeout: TEST_LIMIT_MS }, async (t) => {
  const head = git(repo, "rev-parse", "HEAD");
  const preview = churn(["skill-eval", skill, "--repo", repo, "--repeats", "3"]);
  assert.equal(preview.status, 0, preview.stderr);
  for (const [id, scenario] of [["first", first], ["control", control]] as const) {
    assert.ok(preview.stdout.includes(`  ${id}: ${scenario.title} (${scenario.kind})\n` +
      `    Commit: ${head}; checks: ${scenario.checks.join(", ") || "none"}\n` +
      `    Brief: ${scenario.brief}\n`), preview.stdout);
  }
  assert.ok(preview.stdout.includes("Planned: 12 trials; 12 review opportunities."), preview.stdout);
  assert.ok(preview.stdout.includes(
    `  Estimated tokens with candidate: ${tokens(frontmatter)} always carried; ${tokens(files["SKILL.md"])} on read\n` +
    "  Estimated tokens without candidate: 0 always carried; 0 on read\n",
  ), preview.stdout);
  assert.doesNotMatch(preview.stdout, /evals\//);
  assert.doesNotMatch(preview.stdout, /\$|USD|cost|price/i);
  assert.equal(existsSync(marker), false);

  // An isolated run whose owner dies before any worker launch, as an evaluation's would.
  const path = statePaths(process.env, "t").db;
  const source = (name: string) => JSON.stringify(new URL(`../../src/${name}`, import.meta.url).href);
  const script = `
    import { writeFileSync } from "node:fs";
    import { join } from "node:path";
    import { isolatedCheckoutIntent, openDb, reserveIsolatedRun } from ${source("db.ts")};
    import { withIsolatedCheckout } from ${source("isolated-role-run.ts")};
    const db = openDb(${JSON.stringify(path)});
    reserveIsolatedRun(db, { id: "interrupted", factory: "t", repo: ${JSON.stringify(repo)} });
    await withIsolatedCheckout(${JSON.stringify(repo)}, ${JSON.stringify(head)}, async ({ worktree }) => {
      writeFileSync(join(worktree, "result.txt"), "kept\\n");
      console.log(worktree);
      setInterval(() => {}, 1000);
      await new Promise(() => {});
    }, (worktree) => isolatedCheckoutIntent(db, "interrupted", worktree));
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => { child.kill("SIGKILL"); });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (text) => { stderr += text; });
  const limit = AbortSignal.timeout(60_000);
  const closed = once(child, "close", { signal: limit });
  const [checkout] = await Promise.race([
    once(createInterface({ input: child.stdout }), "line", { signal: limit }),
    closed.then(() => { throw new Error(`the run ended early: ${stderr}`); }),
  ]) as [string];
  child.kill("SIGKILL");
  assert.deepEqual(await closed, [null, "SIGKILL"], stderr);

  const reconciled = churn(["reconcile"]);
  assert.equal(reconciled.status, 0, reconciled.stderr);
  assert.ok(reconciled.stderr.includes(JSON.stringify(checkout)), reconciled.stderr);
  assert.ok(reconciled.stderr.includes("the owner may remove the recorded checkout by hand"), reconciled.stderr);
  const db = openDbForReading(path);
  try {
    assert.equal(db.prepare("SELECT state FROM isolated_runs WHERE run_id = 'interrupted'").get()?.state, "released");
  } finally {
    db.close();
  }
  assert.equal(readFileSync(join(checkout, "result.txt"), "utf8"), "kept\n");
  assert.equal(git(checkout, "rev-parse", "HEAD"), head);
  assert.equal(existsSync(marker), false);
});
