import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { WtError, ensureWorktree, exec, list, merge, remove } from "../src/wt.ts";

const TMP = realpathSync(mkdtempSync(join(tmpdir(), "wt-driver-")));
// Keeps the owner's wt config and hook approvals out of the tests.
process.env.WORKTRUNK_CONFIG_PATH = join(TMP, "user.toml");
process.env.WORKTRUNK_APPROVALS_PATH = join(TMP, "approvals.toml");
process.env.WORKTRUNK_SYSTEM_CONFIG_PATH = join(TMP, "system.toml");
after(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 5 }));

async function git(dir: string, ...args: string[]) {
  const run = await exec("git", ["-C", dir, ...args]);
  assert.equal(run.code, 0, run.stderr);
  return run.stdout.trim();
}

const put = (dir: string, file: string, text: string) => writeFileSync(join(dir, file), text);

async function commit(dir: string, file: string, text: string, message = file) {
  put(dir, file, text);
  await git(dir, "add", file);
  await git(dir, "commit", "-qm", message);
}

async function makeRepo(hooks?: string) {
  const repo = mkdtempSync(join(TMP, "repo-"));
  await git(repo, "init", "-q", "-b", "main");
  await git(repo, "config", "user.name", "test");
  await git(repo, "config", "user.email", "test@example.invalid");
  await git(repo, "config", "commit.gpgsign", "false");
  await commit(repo, "a.txt", "base\n", "init");
  if (hooks) {
    mkdirSync(join(repo, ".config"));
    await commit(repo, ".config/wt.toml", hooks, "hooks");
  }
  return repo;
}

async function makeBranch(hooks?: string) {
  const repo = await makeRepo(hooks);
  return { repo, path: await ensureWorktree(repo, "work", "main") };
}

async function wt(repo: string, ...args: string[]) {
  return exec("wt", ["-C", repo, ...args]);
}

/** Raw wt call with JSON output. SAVE_SAMPLES=1 records what it printed. */
async function json(sample: string, repo: string, ...args: string[]) {
  const run = await wt(repo, ...args, "--format", "json");
  if (process.env.SAVE_SAMPLES && run.stdout) {
    writeFileSync(new URL(`../samples/${sample}.json`, import.meta.url), run.stdout.replaceAll(TMP, "<TMP>"));
  }
  return { ...run, out: run.stdout ? JSON.parse(run.stdout) : undefined };
}

const create = ["switch", "--create", "work", "--base", "main", "--no-cd", "-y"];
const MERGE = ["merge", "main", "-y"];

async function failsWith(promise: Promise<unknown>, exitCode: number, stderr: RegExp) {
  let caught: WtError | undefined;
  await assert.rejects(promise, (error: WtError) => {
    caught = error;
    assert.equal(error.exitCode, exitCode, error.message);
    assert.match(error.stderr, stderr);
    return true;
  });
  return caught!;
}

test("1: create returns a sibling path; --config-set moves it", async () => {
  const repo = await makeRepo();
  const made = await json("switch-created", repo, ...create);
  assert.deepEqual(made.out, {
    action: "created", branch: "work", path: `${repo}.work`, created_branch: true, base_branch: "main",
  });
  const moved = await json(
    "switch-created-custom-path", repo,
    "--config-set", `worktree-path="${TMP}/trees/{{ branch | sanitize }}"`,
    "switch", "--create", "feat/x", "--base", "main", "--no-cd", "-y",
  );
  assert.equal(moved.out.path, `${TMP}/trees/feat-x`);
});

test("2: repeating create fails; switch and ensureWorktree adopt", async () => {
  const repo = await makeRepo();
  await wt(repo, ...create);
  const again = await wt(repo, ...create, "--format", "json");
  assert.equal(again.code, 2);
  assert.equal(again.stdout, "");
  assert.match(again.stderr, /Branch work already exists/);
  const existing = await json("switch-existing", repo, "switch", "work", "--no-cd", "-y");
  assert.deepEqual(existing.out, { action: "existing", branch: "work", path: `${repo}.work` });

  assert.equal(await ensureWorktree(repo, "work", "main"), `${repo}.work`);
  await git(repo, "branch", "lone");
  const adopted = await json("switch-adopted-branch", repo, "switch", "lone", "--no-cd", "-y");
  assert.deepEqual(adopted.out, { action: "created", branch: "lone", path: `${repo}.lone`, created_branch: false });
  assert.equal(await ensureWorktree(repo, "lone", "main"), `${repo}.lone`);
});

test("2: ensureWorktree recovers a deleted worktree directory and keeps the branch", async () => {
  const { repo, path } = await makeBranch();
  rmSync(path, { recursive: true });
  const stale = await wt(repo, "switch", "work", "--no-cd", "-y");
  assert.equal(stale.code, 2);
  assert.match(stale.stderr, /stale/);
  assert.equal(await ensureWorktree(repo, "work", "main"), path);
  assert.ok(existsSync(join(path, "a.txt")));
});

test("2: an unrelated directory at the target path is refused", async () => {
  const repo = await makeRepo();
  mkdirSync(`${repo}.work`);
  put(`${repo}.work`, "keep", "");
  await failsWith(ensureWorktree(repo, "work", "main"), 2, /Directory already exists/);
});

test("3: list reports path, head, dirty, ahead, behind and conflicts", async () => {
  const { repo, path } = await makeBranch();
  put(path, "a.txt", "branch\n");
  await commit(repo, "a.txt", "main\n");
  await json("list", repo, "list");
  const [main, work] = await list(repo);
  assert.equal(main.branch, "main");
  assert.deepEqual(work, {
    branch: "work", path, head: await git(path, "rev-parse", "HEAD"),
    dirty: true, ahead: 0, behind: 1, wouldConflict: true, operation: null, stale: false,
  });
  await git(path, "commit", "-qam", "branch");
  const [, committed] = await list(repo);
  assert.deepEqual([committed.dirty, committed.ahead, committed.wouldConflict], [false, 1, true]);
});

const HOOKS = `post-start = "sleep 1; echo done > marker"
pre-merge = "echo checked"
`;

test("4: without -y an unapproved hook stops the call; -y runs it and records nothing", async () => {
  const repo = await makeRepo(HOOKS);
  const refused = await wt(repo, "switch", "--create", "work", "--base", "main", "--no-cd", "--format", "json");
  assert.equal(refused.code, 3);
  assert.match(refused.stderr, /Cannot prompt for approval/);
  assert.ok(!existsSync(`${repo}.work`));

  const path = await ensureWorktree(repo, "work", "main");
  assert.ok(!existsSync(join(path, "marker")), "post-start runs in the background");
  for (let i = 0; i < 50 && !existsSync(join(path, "marker")); i++) await sleep(100);
  assert.ok(existsSync(join(path, "marker")));
  assert.ok(!existsSync(process.env.WORKTRUNK_APPROVALS_PATH!));
});

test("4: config approvals add records approval in approvals.toml", async () => {
  const repo = await makeRepo(`pre-start = "echo approved"\n`);
  assert.equal((await wt(repo, "config", "approvals", "add", "-y")).code, 0);
  assert.match(readFileSync(process.env.WORKTRUNK_APPROVALS_PATH!, "utf8"), /echo approved/);
  assert.equal((await wt(repo, "switch", "--create", "work", "--no-cd")).code, 0);
  rmSync(process.env.WORKTRUNK_APPROVALS_PATH!);
});

test("4: a failed post-start does not fail the call and shows only in the log", async () => {
  const repo = await makeRepo(`post-start = "exit 9"\n`);
  await ensureWorktree(repo, "work", "main");
  const log = join(repo, ".git/wt/logs/work/project/post-start/runner.log");
  for (let i = 0; i < 50 && !(existsSync(log) && readFileSync(log, "utf8")); i++) await sleep(100);
  assert.match(readFileSync(log, "utf8"), /exit code 9/);
});

test("4: a failed pre-start leaves the worktree, and a retry adopts it without rerunning", async () => {
  const repo = await makeRepo(`pre-start = "exit 9"\n`);
  const failed = await json("switch-pre-start-failed", repo, ...create);
  assert.equal(failed.code, 4);
  assert.equal(failed.out.action, "created");
  assert.equal(await ensureWorktree(repo, "work", "main"), `${repo}.work`);
});

test("4: a failed pre-merge exits 4 and leaves the target alone", async () => {
  const { repo, path } = await makeBranch(`pre-merge = "exit 7"\n`);
  put(path, "c", "c\n");
  const before = await git(repo, "rev-parse", "main");
  const failed = await json("merge-hook-failed", path, ...MERGE);
  assert.equal(failed.code, 4);
  assert.deepEqual([failed.out.merged, failed.out.removed], [false, null]);
  assert.match(failed.stderr, /pre-merge project hook failed \(exit code 7\)/);
  assert.equal(await git(repo, "rev-parse", "main"), before);
  assert.equal(await git(path, "log", "--format=%s", "-1"), "Changes to c");
  await failsWith(merge(repo, "work", "main", "feat: c"), 4, /exit code 7/);
});

test("5: a single clean commit is fast-forwarded; worktree and branch are removed", async () => {
  const { repo, path } = await makeBranch();
  await commit(path, "c", "c\n", "own subject");
  const head = await git(path, "rev-parse", "HEAD");
  const merged = await json("merge-fast-forward", path, ...MERGE);
  assert.deepEqual(merged.out, {
    branch: "work", target: "main", committed: false, squashed: false, rebased: false, merged: true, removed: true,
  });
  assert.equal(await git(repo, "rev-parse", "main"), head);
  assert.equal(await git(repo, "branch", "--list", "work"), "");
  for (let i = 0; i < 50 && existsSync(path); i++) await sleep(100);
  assert.ok(!existsSync(path));
});

test("5: with no LLM, uncommitted changes get a fallback message", async () => {
  const { repo, path } = await makeBranch();
  put(path, "c", "c\n");
  const merged = await json("merge-uncommitted", path, ...MERGE);
  assert.equal(merged.out.merged, true);
  assert.equal(await git(repo, "log", "--format=%s", "-1"), "Changes to c");
});

test("5: merge() squashes commits and changes under the given message", async () => {
  const { repo, path } = await makeBranch();
  await commit(path, "c", "c\n");
  put(path, "d", "d\n");
  const message = `feat: "quoted" $HOME 'x'\n\nbody`;
  await merge(repo, "work", "main", message);
  assert.equal(await git(repo, "log", "--format=%B", "-1"), message);
  assert.equal(await git(repo, "rev-list", "--count", "main"), "2");
});

test("5: a failing message command exits 4 with changes left staged", async () => {
  const { path } = await makeBranch();
  put(path, "c", "c\n");
  const failed = await json("merge-message-command-failed", path, "--config-set", `commit.generation.command="exit 3"`, ...MERGE);
  assert.equal(failed.code, 4);
  assert.match(failed.stderr, /Commit generation command failed/);
  assert.equal(await git(path, "status", "--porcelain"), "A  c");
});

test("5: conflicting uncommitted changes in the target worktree stop the merge", async () => {
  const { repo, path } = await makeBranch();
  put(path, "a.txt", "branch\n");
  put(repo, "a.txt", "owner\n");
  await failsWith(merge(repo, "work", "main", "m"), 2, /conflicting uncommitted changes/);
  assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "owner\n");
});

test("6: wt leaves a conflicting rebase open", async () => {
  const { repo, path } = await makeBranch();
  await commit(path, "a.txt", "branch\n");
  await commit(repo, "a.txt", "main\n");
  const failed = await json("merge-conflict", path, ...MERGE);
  assert.equal(failed.code, 2);
  assert.equal(failed.out.merged, false);
  await json("list-rebasing", repo, "list");
  const [, work] = await list(repo);
  assert.deepEqual([work.operation, work.dirty, work.branch], ["rebase", true, "work"]);
  await failsWith(merge(repo, "work", "main", "m"), 2, /already in progress/);
  assert.equal((await list(repo))[1].operation, "rebase", "merge() leaves a rebase it did not start");
  await git(path, "rebase", "--abort");
  assert.equal((await list(repo))[1].dirty, false);
});

test("6: merge() aborts its own conflicting rebase", async () => {
  const { repo, path } = await makeBranch();
  await commit(path, "a.txt", "branch\n");
  await commit(repo, "a.txt", "main\n");
  const head = await git(path, "rev-parse", "HEAD");
  const error = await failsWith(merge(repo, "work", "main", "m"), 2, /CONFLICT/);
  assert.equal(error.conflict, true);
  assert.equal(await git(path, "rev-parse", "HEAD"), head);
  assert.equal(await git(path, "status", "--porcelain"), "");
});

test("7: --no-remove keeps the worktree, and merge() is safe to repeat", async () => {
  const { repo, path } = await makeBranch();
  put(path, "c", "c\n");
  const kept = await json("merge-no-remove", path, ...MERGE, "--no-remove");
  assert.deepEqual([kept.out.merged, kept.out.removed], [true, false]);
  await merge(repo, "work", "main", "m");
  await merge(repo, "work", "main", "m");
  assert.ok(existsSync(path));
  assert.equal(await git(repo, "rev-list", "--count", "main"), "2");
});

test("8: a merged branch is removed, and removing it again is a no-op", async () => {
  const { repo, path } = await makeBranch();
  const removed = await json("remove-merged", repo, "remove", "work", "--foreground", "-y");
  assert.equal(removed.out[0].branch_outcome, "deleted");
  assert.ok(!existsSync(path));
  const missing = await wt(repo, "remove", "work", "--foreground", "-y");
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /No branch named work/);
  assert.equal(await remove(repo, "work"), "absent");
});

test("8: an unmerged branch loses its worktree but is kept unless forced", async () => {
  const { repo, path } = await makeBranch();
  await commit(path, "c", "c\n");
  const removed = await json("remove-unmerged", repo, "remove", "work", "--foreground", "-y");
  assert.equal(removed.code, 0);
  assert.equal(removed.out[0].branch_outcome, "retained_unmerged");
  assert.ok(!existsSync(path));
  await json("remove-branch-only", repo, "remove", "work", "--foreground", "-y");
  assert.equal(await remove(repo, "work"), "retained_unmerged");
  assert.equal(await remove(repo, "work", { deleteUnmerged: true }), "deleted");
});

test("8: a dirty worktree is refused unless forced, and force leaves a backup ref", async () => {
  const { repo, path } = await makeBranch();
  put(path, "c", "c\n");
  await failsWith(remove(repo, "work"), 2, /has uncommitted changes/);
  assert.ok(existsSync(path));
  assert.equal(await remove(repo, "work", { discardChanges: true }), "deleted");
  assert.notEqual(await git(repo, "for-each-ref", "refs/wt-backup/work"), "");
});

test("8: removing a stale worktree prunes it", async () => {
  const { repo, path } = await makeBranch();
  rmSync(path, { recursive: true });
  await json("list-stale", repo, "list");
  const pruned = await json("remove-stale", repo, "remove", "work", "--foreground", "-y");
  assert.equal(pruned.out[0].pruned, true);
});

test("9: a signing failure exits 5 with git's error on stderr", async () => {
  const { repo, path } = await makeBranch();
  await git(repo, "config", "commit.gpgsign", "true");
  await git(repo, "config", "user.signingkey", "0000000000000000DEADBEEF");
  appendFileSync(join(path, "a.txt"), "change\n");
  const before = await git(repo, "rev-parse", "main");
  const failed = await json("merge-signing-failed", path, ...MERGE);
  assert.equal(failed.code, 5);
  assert.equal(failed.out.merged, false);
  assert.match(failed.stderr, /Failed to commit[\s\S]*gpg failed to sign/);
  await failsWith(merge(repo, "work", "main", "m"), 5, /gpg failed to sign/);
  assert.equal(await git(repo, "rev-parse", "main"), before);
  assert.equal(await git(path, "status", "--porcelain"), "M  a.txt");
});

test("4: merge() runs a pre-merge hook that exists only on the branch", async () => {
  const { repo, path } = await makeBranch();
  mkdirSync(join(path, ".config"));
  put(path, ".config/wt.toml", `pre-merge = "touch '${TMP}/branch-hook-ran'"\n`);
  await merge(repo, "work", "main", "m");
  assert.ok(existsSync(join(TMP, "branch-hook-ran")));
});
