// What the launch of a first review lets a Claude Code reviewer run. The real wt and git, and an hc that starts nothing.
import { git, HOME, makeRepo, repo, worker } from "../env.ts";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { HcDriver } from "@churn/contracts";
import { statePaths } from "@churn/journal";
import { wtDriver } from "@churn/wt";
import { claimAttempt, openDb } from "../../src/db.ts";
import { launchAttempt, loadFactory } from "../../src/start.ts";
import { sectionOf } from "../brief-layout.ts";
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
  generatedPaths: ["dist/**"]
  merge:
    target: main
  checks:
    typecheck: { run: "true" }
blueprint:
  worker: foreman
  start: { to: work }
  stages:
    work: { worker: implementer, prompt: Do the work., x-churn: { checks: [typecheck] }, to: review }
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
  ".factory/workers/implementer/worker.md": worker("implement"),
  ".factory/workers/reviewer/worker.md": worker("review", "harness:\n  type: claude-code\n  model: sonnet\n"),
  "dead.txt": "buried\n",
  "dist/out.js": "one\n",
  "dist/st*r.js": "one\n",
  "kept.txt": "one\n",
  "package-lock.json": "one\n",
});
writeFileSync(join(HOME!, ".claude.json"), JSON.stringify({ projects: { [repo]: { hasTrustDialogAccepted: true } } }));

test("a first review may run the one-file command of each file that its brief leaves out, and of no other", async () => {
  const worktree = await wtDriver.ensure(repo, "churn/a", "main");
  git(worktree.path, "rm", "-q", "dead.txt");
  for (const name of ["dist/out.js", "dist/st*r.js", "kept.txt", "package-lock.json"]) {
    writeFileSync(join(worktree.path, name), "two\n");
  }
  git(worktree.path, "commit", "-q", "-a", "-m", "change");

  const paths = statePaths(process.env, "t");
  mkdirSync(dirname(paths.db), { recursive: true });
  const db = openDb(paths.db);
  try {
    const factory = await loadFactory(repo);
    const claim = claimAttempt(db, {
      factory: "t", repo, slug: "a", title: "a", goal: "g", definitionHash: factory.hash, role: "reviewer",
      checks: [], minutes: 1, lastRunDir: 0, runDir: paths.attempt,
    });
    assert.ok("attemptId" in claim);
    const { attemptId: id, runDir, startedAt } = claim;
    const hc = { run: async () => ({ address: "t1" }), list: async () => [] } as unknown as HcDriver;
    await launchAttempt({ db, hc, paths, factory }, {
      id, order: "a", role: "reviewer", repo, title: "a", brief: "b", checks: [], runDir, startedAt,
    });

    const brief = readFileSync(join(runDir, "brief.md"), "utf8");
    const command = /\n(git --no-pager .+ -- )<path>\n/.exec(sectionOf(brief, "Files not pasted"))![1]!;
    const { allow } = JSON.parse(readFileSync(join(runDir, "settings.json"), "utf8")).permissions;
    assert.deepEqual(
      (allow as string[]).filter((rule) => rule.includes("--literal-pathspecs")),
      ["dead.txt", "dist/out.js", "package-lock.json"].map((path) => `Bash(${command}${path})`),
    );
    // The others stayed in the brief.
    assert.deepEqual(sectionOf(brief, "Diff").match(/^diff --git .*$/gm), [
      "diff --git a/dist/st*r.js b/dist/st*r.js", "diff --git a/kept.txt b/kept.txt",
    ]);
  } finally {
    db.close();
  }
});
