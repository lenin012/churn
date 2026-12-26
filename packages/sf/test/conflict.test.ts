// The rebase at an attempt's start, and the conflict a worker resolves, through `sf start` with stub workers.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { finished, git, hc, json, makeRepo, repo, root, sf, PROJECT_STATE_DIR, started, worker } from "./env.ts";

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
  checks:
    fine: { run: "true" }
blueprint:
  worker: foreman
  start:
    to: work
  stages:
    work:
      worker: implementer
      prompt: Do the work.
      x-sf: { checks: [fine] }
      to: end
`,
  ".factory/workers/foreman/worker.md": worker("foreman"),
  ".factory/workers/implementer/worker.md": worker("implement"),
  ".factory/workers/unchecked/worker.md": worker("custom"),
});

const options = { timeout: 120_000 };
const worktree = (slug: string) => `${repo}.sf-${slug}`;
const head = (ref: string) => git(repo, "rev-parse", ref);
const done = (subject: string) => `say Did it.\\nCOMMIT: ${subject}\\nOUTCOME: done`;

function commitOnMain(file: string, text: string) {
  writeFileSync(join(repo, file), `${text}\n`);
  git(repo, "add", file);
  git(repo, "commit", "-q", "-m", `main: ${file}`);
}

/** Runs one stub worker to its end. */
async function attempt(slug: string, script: string, role = "implementer") {
  const { terminal, runDir } = started(role, slug, script);
  await finished(terminal);
  await hc.rm(terminal);
  return {
    record: json(runDir, "attempt.json"),
    result: json(runDir, "attempt-result.json"),
    brief: readFileSync(join(runDir, "brief.md"), "utf8"),
  };
}

function ending(id: string) {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "sf.sqlite"), { timeout: 5_000 });
  try {
    return JSON.parse(db.prepare("SELECT payload FROM events WHERE event_id = ?").get(`ended:${id}`)!.payload as string);
  } finally {
    db.close();
  }
}

/** A work order with one commit on `file`, after which main changes the same file. */
async function conflicting(slug: string, file: string) {
  await attempt(slug, `write ${file} branch\n${done(`add ${file}`)}`);
  commitOnMain(file, "main");
}

test("a second attempt starts on the target that moved, and its base is the rebased head", options, async () => {
  await attempt("moved", `write moved-a yes\n${done("add moved-a")}`);
  const before = head("sf/moved");
  commitOnMain("elsewhere", "x");
  const { record, brief } = await attempt("moved", "say Nothing to do.\\nOUTCOME: failed");

  assert.notEqual(record.base, before);
  assert.equal(record.base, head("sf/moved"));
  assert.equal(head("sf/moved^"), head("main"));
  assert.doesNotMatch(brief, /Resolve the conflict/);
});

test("a role without checks is not rebased", options, async () => {
  await attempt("unchecked", `write unchecked-a yes\n${done("add unchecked-a")}`, "unchecked");
  const before = head("sf/unchecked");
  commitOnMain("unrelated", "x");
  const { record } = await attempt("unchecked", "say Looked.\\nOUTCOME: failed", "unchecked");

  assert.equal(record.base, before);
  assert.equal(head("sf/unchecked"), before);
});

test("a conflict reaches the brief, and the worker's resolution is the one commit over the target", options, async () => {
  await conflicting("resolved", "clash");
  const { record, result, brief } = await attempt("resolved", `write clash both\n${done("feat: keep both")}`);

  assert.match(brief, /## Resolve the conflict first[\s\S]*\n- clash\n[\s\S]*- CONFLICT \(add\/add\): Merge conflict in clash/);
  assert.match(brief, /the wrapper commits when you report\.\nThe commit takes the work order's title, so your `COMMIT:` line must say only how you resolved the conflict\.\n\nYou cannot delete a file\. [\s\S]*do not empty it or leave it half done: report\n`needs_input` and name the file\.\n/);
  assert.match(brief, /and name the file\.\n\nThis work order's commits so far:\n\n- add clash\n/);
  assert.notEqual(record.base, head("main"));
  // Only the resolution is counted: two markers, the divider, both sides, and the new line.
  assert.equal(result.changedLines, 6);
  assert.equal(ending("resolved/implementer/2").error, undefined);
  assert.equal(git(repo, "rev-list", "--count", "main..sf/resolved"), "1");
  assert.equal(
    git(repo, "log", "-1", "--format=%B", "sf/resolved"),
    "Work on resolved\n\nWork order resolved, attempt resolved/implementer/2.\nConflict resolved: feat: keep both\n\n- add clash",
  );
  assert.equal(git(repo, "show", "sf/resolved:clash"), "both");
});

test("a worker that leaves the markers fails, and the event names the file", options, async () => {
  await conflicting("marked", "kept");
  const { record } = await attempt("marked", done("feat: nothing"));

  assert.equal(ending("marked/implementer/2").error, "conflict markers are left in kept");
  assert.equal(head("sf/marked"), record.base);
});

test("after no report on a conflict the next brief has the section again, and the edits stay", options, async () => {
  await conflicting("silent", "quiet");
  const first = await attempt("silent", "write half yes");
  assert.equal(first.result.result, "no_report");
  commitOnMain("later", "x");
  const second = await attempt("silent", "say Stopped.\\nOUTCOME: failed");

  assert.match(second.brief, /## Resolve the conflict first[\s\S]*\n- quiet\n/);
  assert.equal(second.record.base, first.record.base);
  assert.ok(existsSync(join(worktree("silent"), "half")));
});

test("a dirty worktree with a moved target still starts, and is not rebased", options, async () => {
  await attempt("dirty", "write loose yes\nsay Not yet.\\nOUTCOME: needs_input");
  const before = head("sf/dirty");
  commitOnMain("onward", "x");
  const { record } = await attempt("dirty", "say Stopped.\\nOUTCOME: failed");

  assert.equal(record.base, before);
  assert.ok(existsSync(join(worktree("dirty"), "loose")));
});

test("a rebase past its time limit leaves the attempt not started, and no rebase open", options, async () => {
  await attempt("hung", `write hung-a yes\n${done("add hung-a")}`);
  const before = head("sf/hung");
  commitOnMain("hung-b", "x");
  const program = join(root, "hung-gpg");
  writeFileSync(program, "#!/bin/sh\nsleep 3201\n", { mode: 0o755 });
  git(repo, "config", "commit.gpgsign", "true");
  git(repo, "config", "gpg.program", program);
  try {
    const brief = join(root, "hung.md");
    writeFileSync(brief, "# Work on hung\n\nstub:\nsay Looked.\\nOUTCOME: failed\n");
    // Long enough for the rebase to be open when the limit passes.
    const { status } = sf(["start", "implementer", "--brief", brief, "--order", "hung"], { SF_COMMIT_LIMIT_MS: "2000" });
    assert.equal(status, 1);
  } finally {
    git(repo, "config", "commit.gpgsign", "false");
    git(repo, "config", "--unset", "gpg.program");
  }

  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "sf.sqlite"), { timeout: 5_000 });
  try {
    const row = db.prepare("SELECT result, summary FROM attempts WHERE attempt_id = ?").get("hung/implementer/2")!;
    assert.equal(row.result, "not_started");
    assert.match(row.summary as string, /the rebase passed its time limit of 2 seconds/);
  } finally {
    db.close();
  }
  assert.equal(head("sf/hung"), before);
  assert.ok(!existsSync(git(worktree("hung"), "rev-parse", "--path-format=absolute", "--git-path", "rebase-merge")));
});
