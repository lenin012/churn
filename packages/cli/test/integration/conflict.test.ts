// The rebase at an attempt's start, and the conflict a worker resolves, through `churn start` with stub workers.
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { finished, git, hc, json, makeRepo, repo, root, churn, PROJECT_STATE_DIR, started, worker } from "../env.ts";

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
    typecheck: { run: "true" }
blueprint:
  worker: foreman
  start:
    to: work
  stages:
    work:
      worker: implementer
      prompt: Do the work.
      x-churn: { checks: [typecheck] }
      to: end
`,
  ".factory/workers/foreman/worker.md": worker("foreman"),
  ".factory/workers/implementer/worker.md": worker("implement"),
  ".factory/workers/unchecked/worker.md": worker("custom"),
});

const options = { timeout: 120_000 };
const worktree = (slug: string) => `${repo}.churn-${slug}`;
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
    runDir,
    record: json(runDir, "attempt.json"),
    result: json(runDir, "attempt-result.json"),
    brief: readFileSync(join(runDir, "brief.md"), "utf8"),
  };
}

function ending(id: string) {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { timeout: 5_000 });
  try {
    return JSON.parse(db.prepare("SELECT payload FROM events WHERE event_id = ?").get(`ended:${id}`)!.payload as string);
  } finally {
    db.close();
  }
}

/** A work order with one commit on `file`, after which main changes the same file. */
async function conflicting(slug: string, file: string) {
  await attempt(slug, `write ${file} branch\n${done(`feat: add ${file}`)}`);
  commitOnMain(file, "main");
}

test("a second attempt starts on the target that moved, and its base is the rebased head", options, async () => {
  await attempt("moved", `write moved-a yes\n${done("feat: add moved-a")}`);
  const before = head("churn/moved");
  commitOnMain("elsewhere", "x");
  const { record, brief } = await attempt("moved", "say Nothing to do.\\nOUTCOME: failed");

  assert.notEqual(record.base, before);
  assert.equal(record.base, head("churn/moved"));
  assert.equal(head("churn/moved^"), head("main"));
  assert.doesNotMatch(brief, /Resolve the conflict/);
});

test("a role without checks is not rebased", options, async () => {
  await attempt("unchecked", `write unchecked-a yes\n${done("feat: add unchecked-a")}`, "unchecked");
  const before = head("churn/unchecked");
  commitOnMain("unrelated", "x");
  const { record } = await attempt("unchecked", "say Looked.\\nOUTCOME: failed", "unchecked");

  assert.equal(record.base, before);
  assert.equal(head("churn/unchecked"), before);
});

test("a conflict reaches the brief, and the worker's resolution is the one commit over the target", options, async () => {
  await conflicting("resolved", "clash");
  const { record, result, brief } = await attempt("resolved", `write clash both\n${done("keep both sides")}`);

  assert.match(brief, /## Resolve the conflict first[\s\S]*\n- clash\n[\s\S]*- CONFLICT \(add\/add\): Merge conflict in clash/);
  assert.match(brief, /the wrapper commits when you report\.\nThe commit takes the work order's title, so your `COMMIT:` line must say only how you resolved the conflict\.\n\nIf the right resolution is to delete a file, run `churn rm <path>` exactly as written, with no prefix such as `cd \.\.\.`\.\nDo not empty the file or leave it half done\.\n/);
  assert.match(brief, /leave it half done\.\n\nThis work order's commits so far:\n\n- feat: add clash\n/);
  assert.notEqual(record.base, head("main"));
  // Only the resolution is counted: two markers, the divider, both sides, and the new line.
  assert.equal(result.changedLines, 6);
  assert.equal(ending("resolved/implementer/2").error, undefined);
  assert.equal(git(repo, "rev-list", "--count", "main..churn/resolved"), "1");
  assert.equal(
    git(repo, "log", "-1", "--format=%B", "churn/resolved"),
    "Work on resolved\n\nWork order resolved, attempt resolved/implementer/2.\nConflict resolved: keep both sides\n\n- feat: add clash",
  );
  assert.equal(git(repo, "show", "churn/resolved:clash"), "both");
});

test("a worker resolves a change against a deletion by deleting with `churn rm`", options, async () => {
  commitOnMain("doomed", "x");
  await attempt("dropped", `write doomed changed\nwrite survivor yes\n${done("fix: change doomed")}`);
  git(repo, "rm", "-q", "doomed");
  git(repo, "commit", "-q", "-m", "main: drop doomed");
  const { brief } = await attempt("dropped", "churn rm doomed\nsay Resolved.\\nOUTCOME: done");

  assert.match(brief, /## Resolve the conflict first[\s\S]*\n- doomed\n[\s\S]*`churn rm <path>`/);
  assert.equal(ending("dropped/implementer/2").error, undefined);
  assert.equal(git(repo, "log", "-1", "--format=%B", "churn/dropped"), "Work on dropped\n\nWork order dropped, attempt dropped/implementer/2.\n\n- fix: change doomed");
  assert.equal(git(repo, "rev-list", "--count", "main..churn/dropped"), "1");
  const files = git(repo, "ls-tree", "-r", "--name-only", "churn/dropped").split("\n");
  assert.ok(!files.includes("doomed"));
  assert.ok(files.includes("survivor"));
});

test("a worker that leaves the markers fails, and the event names the file", options, async () => {
  await conflicting("marked", "kept");
  const { record } = await attempt("marked", done("feat: nothing"));

  assert.equal(ending("marked/implementer/2").error, "conflict markers are left in kept");
  assert.equal(head("churn/marked"), record.base);
});

test("after no report on a conflict the next brief has the section again, and the edits stay", options, async () => {
  await conflicting("silent", "quiet");
  const first = await attempt("silent", "write half yes\nsay Half.");
  assert.equal(first.result.result, "no_report");
  commitOnMain("later", "x");
  const second = await attempt("silent", "say Stopped.\\nOUTCOME: failed");

  assert.match(second.brief, /## Resolve the conflict first[\s\S]*\n- quiet\n/);
  assert.equal(second.record.base, first.record.base);
  assert.ok(existsSync(join(worktree("silent"), "half")));
});

test("a dirty worktree with a moved target still starts, and is not rebased", options, async () => {
  await attempt("dirty", "write loose yes\nsay Not yet.\\nOUTCOME: needs_input");
  const before = head("churn/dirty");
  commitOnMain("onward", "x");
  const { record } = await attempt("dirty", "say Stopped.\\nOUTCOME: failed");

  assert.equal(record.base, before);
  assert.ok(existsSync(join(worktree("dirty"), "loose")));
});

test("a worker deletes a tracked file and an untracked one with `churn rm`", options, async () => {
  commitOnMain("rm-tracked", "x");
  await attempt("removes", `write rm-loose yes\nchurn rm rm-tracked\nchurn rm rm-loose\n${done("fix: remove them")}`);

  const files = git(repo, "ls-tree", "-r", "--name-only", "churn/removes").split("\n");
  assert.ok(!files.includes("rm-tracked"));
  assert.ok(!files.includes("rm-loose"));
});

test("the lines of a file that `churn rm` deletes count as changed", options, async () => {
  commitOnMain("rm-lines", "one\ntwo\nthree");
  const { result } = await attempt("shortened", `churn rm rm-lines\n${done("fix: remove rm-lines")}`);

  assert.equal(result.changedLines, 3);
});

test("`churn rm` deletes one file inside the worktree, and refuses everything else", options, async () => {
  const { runDir } = await attempt("refused", "say Looked.\\nOUTCOME: failed");
  const tree = worktree("refused");
  const env = { CHURN_WORKER: "1", CHURN_ATTEMPT: runDir };
  const outside = join(root, "rm-outside");
  const away = join(root, "rm-away");
  writeFileSync(outside, "keep\n");
  mkdirSync(away);
  writeFileSync(join(away, "rm-far"), "keep\n");
  mkdirSync(join(tree, "rm-folder"));
  writeFileSync(join(tree, "rm-target"), "keep\n");
  symlinkSync(away, join(tree, "rm-way-out"));
  symlinkSync(outside, join(tree, "rm-link-out"));
  symlinkSync(join(root, "rm-nothing"), join(tree, "rm-dangling"));
  // A `..` after a linked folder leads above the folder's target, not back into the worktree.
  symlinkSync("rm-way-out/../rm-nothing", join(tree, "rm-sly"));
  symlinkSync("rm-target", join(tree, "rm-link-in"));

  const refused = [
    [join(tree, "rm-folder")],
    [tree],
    [outside],
    [`${tree}/../rm-outside`],
    [join(tree, "rm-way-out", "rm-far")],
    [join(tree, "rm-link-out")],
    [join(tree, "rm-dangling")],
    [join(tree, "rm-sly")],
    [join(tree, ".git")],
    [join(tree, ".GIT")],
    [join(tree, "rm-missing")],
    [join(tree, "rm-target"), join(tree, "rm-link-in")],
  ];
  for (const paths of refused) assert.notEqual(churn(["rm", ...paths], env).status, 0, paths.join(" "));
  const left = ["rm-folder", "rm-target", "rm-way-out", "rm-link-out", "rm-dangling", "rm-sly", "rm-link-in", ".git"];
  for (const name of left) assert.ok(lstatSync(join(tree, name)), name);
  assert.ok(existsSync(outside));
  assert.ok(existsSync(join(away, "rm-far")));

  const removed = churn(["rm", join(tree, "rm-link-in")], env);
  assert.equal(removed.status, 0, removed.stderr);
  assert.ok(!lstatSync(join(tree, "rm-link-in"), { throwIfNoEntry: false }));
  assert.ok(existsSync(join(tree, "rm-target")));

  const unmarked = churn(["rm", join(tree, "rm-target")], { CHURN_WORKER: "1" });
  assert.notEqual(unmarked.status, 0);
  assert.match(unmarked.stderr, /`churn rm` works only inside an attempt/);
  assert.ok(existsSync(join(tree, "rm-target")));
});

test("a rebase past its time limit leaves the attempt not started, and no rebase open", options, async () => {
  await attempt("hung", `write hung-a yes\n${done("feat: add hung-a")}`);
  const before = head("churn/hung");
  commitOnMain("hung-b", "x");
  const program = join(root, "hung-gpg");
  writeFileSync(program, "#!/bin/sh\nsleep 3201\n", { mode: 0o755 });
  git(repo, "config", "commit.gpgsign", "true");
  git(repo, "config", "gpg.program", program);
  try {
    const brief = join(root, "hung.md");
    writeFileSync(brief, "# Work on hung\n\nstub:\nsay Looked.\\nOUTCOME: failed\n");
    // Long enough for the rebase to be open when the limit passes.
    const { status } = churn(["start", "implementer", "--brief", brief, "--order", "hung"], { CHURN_COMMIT_LIMIT_MS: "2000" });
    assert.equal(status, 1);
  } finally {
    git(repo, "config", "commit.gpgsign", "false");
    git(repo, "config", "--unset", "gpg.program");
  }

  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { timeout: 5_000 });
  try {
    const row = db.prepare("SELECT result, summary FROM attempts WHERE attempt_id = ?").get("hung/implementer/2")!;
    assert.equal(row.result, "not_started");
    assert.match(row.summary as string, /the rebase passed its time limit of 2 seconds/);
  } finally {
    db.close();
  }
  assert.equal(head("churn/hung"), before);
  assert.ok(!existsSync(git(worktree("hung"), "rev-parse", "--path-format=absolute", "--git-path", "rebase-merge")));
});
