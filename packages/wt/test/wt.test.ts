import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { WtError } from "@sf/contracts";
import { wtDriver as wt } from "../src/index.ts";

const TMP = realpathSync(mkdtempSync(join(tmpdir(), "sf-wt-")));
// Keeps the owner's wt, git, and gpg settings out of the tests.
process.env.WORKTRUNK_CONFIG_PATH = join(TMP, "user.toml");
process.env.WORKTRUNK_APPROVALS_PATH = join(TMP, "approvals.toml");
process.env.WORKTRUNK_SYSTEM_CONFIG_PATH = join(TMP, "system.toml");
process.env.GIT_CONFIG_GLOBAL = join(TMP, "gitconfig");
process.env.GNUPGHOME = mkdtempSync(join(TMP, "gpg-"));
after(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 5 }));

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: "pipe" }).trim();

function put(dir: string, file: string, text: string) {
  mkdirSync(join(dir, file, ".."), { recursive: true });
  writeFileSync(join(dir, file), text);
}

function commitFile(dir: string, file: string, text: string) {
  put(dir, file, text);
  git(dir, "add", file);
  git(dir, "commit", "-qm", file);
}

function makeRepo(hooks?: string) {
  const repo = mkdtempSync(join(TMP, "repo-"));
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "test");
  git(repo, "config", "user.email", "test@example.invalid");
  git(repo, "config", "commit.gpgsign", "false");
  commitFile(repo, "a.txt", "base\n");
  if (hooks) commitFile(repo, ".config/wt.toml", hooks);
  return repo;
}

async function makeBranch() {
  const repo = makeRepo();
  const { path } = await wt.ensure(repo, "work", "main");
  return { repo, path };
}

function breakSigning(repo: string) {
  git(repo, "config", "commit.gpgsign", "true");
  git(repo, "config", "user.signingkey", "0000000000000000DEADBEEF");
}

const signingError = (error: unknown) => error instanceof WtError && /failed to sign/.test(error.message);

async function waitFor(file: string) {
  for (let i = 0; i < 100 && !existsSync(file); i++) await sleep(100);
  assert.ok(existsSync(file), file);
}

test("ensure twice gives the same worktree; find reports it", async () => {
  const repo = makeRepo();
  assert.equal(await wt.find(repo, "work"), undefined);
  const first = await wt.ensure(repo, "work", "main");
  assert.deepEqual(first, { branch: "work", path: `${repo}.work`, head: git(repo, "rev-parse", "main"), dirty: false });
  put(first.path, "c", "c\n");
  const second = await wt.ensure(repo, "work", "main");
  assert.deepEqual(second, { ...first, dirty: true });
  assert.deepEqual(await wt.find(repo, "work"), second);
});

test("ensure adopts a branch that has no worktree and ignores base", async () => {
  const repo = makeRepo();
  git(repo, "branch", "lone");
  commitFile(repo, "b", "b\n");
  const { head } = await wt.ensure(repo, "lone", "main");
  assert.equal(head, git(repo, "rev-parse", "lone"));
});

test("ensure recovers a deleted worktree directory and keeps the branch", async () => {
  const { repo, path } = await makeBranch();
  commitFile(path, "c", "c\n");
  const head = git(path, "rev-parse", "HEAD");
  rmSync(path, { recursive: true });
  assert.equal(await wt.find(repo, "work"), undefined);
  assert.deepEqual(await wt.ensure(repo, "work", "main"), { branch: "work", path, head, dirty: false });
  assert.ok(existsSync(join(path, "c")));
});

test("commit takes everything not ignored under the given message", async () => {
  const { repo, path } = await makeBranch();
  commitFile(path, ".gitignore", "ignored\n");
  put(path, "a.txt", "changed\n");
  put(path, "new", "new\n");
  put(path, "ignored", "x\n");
  const message = `feat: "quoted" $HOME 'x'\n\nbody`;
  const made = await wt.commit(path, message);
  assert.deepEqual(made, { head: git(repo, "rev-parse", "work"), committed: true });
  assert.equal(git(path, "log", "-1", "--format=%B"), message);
  assert.equal(git(path, "status", "--porcelain"), "");
  assert.equal(git(path, "ls-files", "ignored"), "");
});

test("commit with nothing to commit returns the same head", async () => {
  const { path } = await makeBranch();
  assert.deepEqual(await wt.commit(path, "m"), { head: git(path, "rev-parse", "HEAD"), committed: false });
});

test("rebase reports unchanged, then rebased", async () => {
  const { repo, path } = await makeBranch();
  commitFile(path, "c", "c\n");
  const head = git(path, "rev-parse", "HEAD");
  assert.deepEqual(await wt.rebase(path, "main"), { status: "unchanged", head });
  commitFile(repo, "b", "b\n");
  const rebased = await wt.rebase(path, "main");
  assert.deepEqual(rebased, { status: "rebased", head: git(path, "rev-parse", "HEAD") });
  assert.notEqual(git(path, "rev-parse", "HEAD"), head);
});

async function makeConflict() {
  const made = await makeBranch();
  commitFile(made.path, "a.txt", "branch\n");
  commitFile(made.repo, "a.txt", "main\n");
  return made;
}

const rebaseOpen = (path: string) => existsSync(git(path, "rev-parse", "--path-format=absolute", "--git-path", "rebase-merge"));

test("a conflict returns the files and leaves no rebase open", async () => {
  const { path } = await makeConflict();
  const head = git(path, "rev-parse", "HEAD");
  assert.deepEqual(await wt.rebase(path, "main"), { status: "conflict", files: ["a.txt"] });
  assert.ok(!rebaseOpen(path));
  assert.equal(git(path, "rev-parse", "HEAD"), head);
  assert.equal(git(path, "status", "--porcelain"), "");
});

test("rebase leaves alone a rebase it did not start", async () => {
  const { path } = await makeConflict();
  assert.throws(() => git(path, "rebase", "main"));
  await assert.rejects(wt.rebase(path, "main"), WtError);
  assert.ok(rebaseOpen(path));
});

test("a signing failure in commit, rebase, or merge is a WtError that says so", async () => {
  const { repo, path } = await makeBranch();
  breakSigning(repo);
  put(path, "c", "c\n");
  await assert.rejects(wt.commit(path, "m"), signingError);
  await assert.rejects(wt.merge(repo, "work", "main", "m"), signingError);

  git(repo, "config", "commit.gpgsign", "false");
  git(path, "commit", "-qm", "c");
  commitFile(repo, "b", "b\n");
  const head = git(path, "rev-parse", "HEAD");
  breakSigning(repo);
  await assert.rejects(wt.rebase(path, "main"), signingError);
  assert.ok(!rebaseOpen(path));
  assert.equal(git(path, "rev-parse", "HEAD"), head);
});

test("a commit past its time limit is stopped with everything it started", async () => {
  const { repo, path } = await makeBranch();
  const program = join(mkdtempSync(join(TMP, "sign-")), "gpg");
  writeFileSync(program, "#!/bin/sh\ntrap '' TERM; sleep 3181 & sleep 3182\n", { mode: 0o755 });
  git(repo, "config", "commit.gpgsign", "true");
  git(repo, "config", "gpg.program", program);
  put(path, "c", "c\n");
  const head = git(path, "rev-parse", "HEAD");
  await assert.rejects(wt.commit(path, "m", 2_000), /(?=.*time limit)(?=.*signing prompt)/);
  assert.equal(git(path, "rev-parse", "HEAD"), head);
  const running = () => spawnSync("pgrep", ["-f", "sleep 318[12]"]).status !== 1;
  for (let i = 0; i < 20 && running(); i++) await sleep(100);
  assert.ok(!running());

  git(repo, "config", "commit.gpgsign", "false");
  assert.equal((await wt.commit(path, "m")).committed, true);
});

test("merge lands two commits as one with the given message and keeps the worktree", async () => {
  const { repo, path } = await makeBranch();
  commitFile(path, "c", "c\n");
  commitFile(path, "d", "d\n");
  const tree = git(path, "rev-parse", "HEAD^{tree}");
  const message = "feat: c and d\n\nbody";
  const merged = await wt.merge(repo, "work", "main", message);
  assert.deepEqual(merged, { status: "merged", targetHead: git(repo, "rev-parse", "main") });
  assert.equal(git(repo, "rev-list", "--count", "main"), "2");
  assert.equal(git(repo, "log", "-1", "--format=%B", "main"), message);
  assert.equal(git(repo, "rev-parse", "main^{tree}"), tree);
  assert.ok(existsSync(path));
});

test("a moved target gives target_moved and changes neither branch", async () => {
  const { repo, path } = await makeBranch();
  commitFile(path, "c", "c\n");
  commitFile(path, "d", "d\n");
  commitFile(repo, "b", "b\n");
  const before = [git(repo, "rev-parse", "main"), git(repo, "rev-parse", "work")];
  assert.deepEqual(await wt.merge(repo, "work", "main", "m"), { status: "target_moved" });
  assert.deepEqual([git(repo, "rev-parse", "main"), git(repo, "rev-parse", "work")], before);
});

test("merge fails when the target worktree has conflicting uncommitted changes", async () => {
  const { repo, path } = await makeBranch();
  commitFile(path, "a.txt", "branch\n");
  put(repo, "a.txt", "owner\n");
  const before = git(repo, "rev-parse", "main");
  const merged = await wt.merge(repo, "work", "main", "m");
  assert.equal(merged.status, "failed");
  assert.match(merged.status === "failed" ? merged.message : "", /uncommitted changes/);
  assert.equal(git(repo, "rev-parse", "main"), before);
  assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "owner\n");
});

test("fastForward lands the branch's own commits, and a moved or dirty target stays", async () => {
  const { repo, path } = await makeBranch();
  commitFile(path, "c", "c\n");
  commitFile(path, "d", "d\n");
  const tip = git(path, "rev-parse", "HEAD");
  put(repo, "c", "owner\n");
  const failed = await wt.fastForward(path, "main");
  assert.match(failed.status === "failed" ? failed.message : "", /uncommitted changes/);
  rmSync(join(repo, "c"));

  assert.deepEqual(await wt.fastForward(path, "main"), { status: "merged", targetHead: tip });
  assert.deepEqual(await wt.fastForward(path, "main"), { status: "merged", targetHead: tip });
  assert.equal(git(repo, "rev-list", "--count", "main"), "3");

  commitFile(repo, "b", "b\n");
  commitFile(path, "e", "e\n");
  const main = git(repo, "rev-parse", "main");
  assert.deepEqual(await wt.fastForward(path, "main"), { status: "target_moved" });
  assert.equal(git(repo, "rev-parse", "main"), main);
});

test("remove succeeds twice for a merged branch", async () => {
  const { repo, path } = await makeBranch();
  commitFile(path, "c", "c\n");
  await wt.merge(repo, "work", "main", "m");
  assert.deepEqual(await wt.remove(repo, "work"), { removed: true, branchKept: false });
  assert.ok(!existsSync(path));
  assert.equal(await wt.resolve(repo, "work"), undefined);
  assert.deepEqual(await wt.remove(repo, "work"), { removed: false, branchKept: false });
});

test("remove succeeds twice for an unmerged branch, which is kept", async () => {
  const { repo, path } = await makeBranch();
  commitFile(path, "c", "c\n");
  assert.deepEqual(await wt.remove(repo, "work"), { removed: true, branchKept: true });
  assert.ok(!existsSync(path));
  assert.deepEqual(await wt.remove(repo, "work"), { removed: false, branchKept: true });
});

test("remove throws for a dirty worktree", async () => {
  const { repo, path } = await makeBranch();
  put(path, "c", "c\n");
  await assert.rejects(wt.remove(repo, "work"), WtError);
  assert.ok(existsSync(join(path, "c")));
});

test("resolve, isAncestor, changedPaths, and diff read the branch", async () => {
  const { repo, path } = await makeBranch();
  const base = git(repo, "rev-parse", "main");
  commitFile(path, "dir/with space", "c\n");
  commitFile(repo, "b", "b\n");
  assert.equal(await wt.resolve(repo, "main"), git(repo, "rev-parse", "main"));
  assert.equal(await wt.resolve(repo, "nope"), undefined);
  assert.equal(await wt.isAncestor(repo, base, "work"), true);
  assert.equal(await wt.isAncestor(repo, "main", "work"), false);
  assert.deepEqual(await wt.changedPaths(path, "main"), ["dir/with space"]);
  assert.match(await wt.diff(path, "main"), /^\+c$/m);
});

test("creation hooks come from the base, not from the checkout wt is called in", async () => {
  const marker = join(TMP, "from-base");
  const stray = join(TMP, "from-checkout");
  const repo = makeRepo(`pre-start = "echo {{ base }} > '${marker}'"\npost-start = "echo done > post-marker"\n`);
  put(repo, ".config/wt.toml", `pre-switch = "touch '${stray}'"\npre-start = "touch '${stray}'"\n`);
  const { path } = await wt.ensure(repo, "work", "main");
  assert.equal(readFileSync(marker, "utf8"), "main\n");
  await waitFor(join(path, "post-marker"));
  assert.ok(!existsSync(stray));
});

test("a failed pre-start makes ensure throw", async () => {
  const repo = makeRepo(`pre-start = "exit 9"\n`);
  await assert.rejects(wt.ensure(repo, "work", "main"), (e) => e instanceof WtError && /exit code 9/.test(e.message));
});

test("a .config/wt.toml written on the branch never runs", async () => {
  const marker = join(TMP, "branch-hook");
  const events = ["switch", "start", "commit", "merge", "remove"].flatMap((e) => [`pre-${e}`, `post-${e}`]);
  const hooks = events.map((event) => `${event} = "touch '${marker}'"\n`).join("");
  const { repo, path } = await makeBranch();

  put(path, ".config/wt.toml", hooks);
  await wt.ensure(repo, "work", "main");
  await wt.commit(path, "m");
  commitFile(repo, "b", "b\n");
  assert.equal((await wt.rebase(path, "main")).status, "rebased");
  await wt.ensure(repo, "work", "main");
  rmSync(path, { recursive: true });
  await wt.ensure(repo, "work", "main");
  put(path, "c", "c\n");
  assert.equal((await wt.fastForward(path, "main")).status, "merged");
  assert.equal((await wt.merge(repo, "work", "main", "m")).status, "merged");
  assert.equal((await wt.remove(repo, "work")).removed, true);
  await sleep(1000); // post-* hooks run in the background
  assert.ok(!existsSync(marker));
});
