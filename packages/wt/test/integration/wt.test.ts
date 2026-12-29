import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { WtError } from "@churn/contracts";
import { wtDriver as wt } from "../../src/index.ts";

const TMP = realpathSync(mkdtempSync(join(tmpdir(), "churn-wt-")));
// Keeps the owner's wt, git, and gpg settings out of the tests.
process.env.WORKTRUNK_CONFIG_PATH = join(TMP, "user.toml");
process.env.WORKTRUNK_APPROVALS_PATH = join(TMP, "approvals.toml");
process.env.WORKTRUNK_SYSTEM_CONFIG_PATH = join(TMP, "system.toml");
process.env.GIT_CONFIG_GLOBAL = join(TMP, "gitconfig");
process.env.GNUPGHOME = mkdtempSync(join(TMP, "gpg-"));
delete process.env.GIT_CONFIG_COUNT;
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

async function makeLeftConflict() {
  const made = await makeConflict();
  commitFile(made.path, "c", "c\n");
  const conflict = await wt.leaveConflict(made.path, "main");
  return { ...made, conflict };
}

const UNRESOLVED = "churn: unresolved";
const subject = (path: string) => git(path, "log", "-1", "--format=%s");
const overMain = (path: string) => git(path, "rev-list", "--count", "main..HEAD");

test("leaveConflict puts the branch on the target as one unsigned commit that holds the markers", async () => {
  const { repo, path } = await makeConflict();
  commitFile(path, "c", "c\n");
  breakSigning(repo);
  git(repo, "config", "merge.conflictStyle", "diff3");
  const conflict = await wt.leaveConflict(path, "main");

  assert.deepEqual(conflict.files, ["a.txt"]);
  assert.deepEqual(conflict.subjects, ["a.txt", "c"]);
  assert.deepEqual(conflict.notes, ["CONFLICT (content): Merge conflict in a.txt"]);
  assert.deepEqual(await wt.unresolved(path), conflict);
  assert.equal(git(path, "status", "--porcelain"), "");
  assert.equal(git(path, "branch", "--show-current"), "work");
  assert.equal(overMain(path), "1");
  assert.equal(git(path, "rev-parse", "HEAD^"), git(repo, "rev-parse", "main"));
  assert.match(readFileSync(join(path, "a.txt"), "utf8"), /^<<<<<<< .*\nmain\n=======\nbranch\n>>>>>>> .*\n$/);
});

test("commit refuses a marker that is left, and names the file", async () => {
  const { path } = await makeLeftConflict();
  const head = git(path, "rev-parse", "HEAD");
  put(path, "other", "trailing space \n");
  await assert.rejects(wt.commit(path, "m"), /^Error: conflict markers are left in a\.txt$/);
  assert.equal(git(path, "rev-parse", "HEAD"), head);
});

test("commit takes a lone divider line, which is no marker", async () => {
  const { path } = await makeLeftConflict();
  put(path, "a.txt", "Both\n=======\n");
  assert.equal((await wt.commit(path, "m")).committed, true);
  assert.equal(git(path, "show", "HEAD:a.txt"), "Both\n=======");
});

test("commit refuses an opening marker that follows a lone divider line", async () => {
  const { path } = await makeLeftConflict();
  const head = git(path, "rev-parse", "HEAD");
  put(path, "a.txt", "Both\n=======\n<<<<<<< ours\n");
  await assert.rejects(wt.commit(path, "m"), /^Error: conflict markers are left in a\.txt$/);
  assert.equal(git(path, "rev-parse", "HEAD"), head);
});

test("commit turns a resolved conflict into one commit that lists what it replaces", async () => {
  const { path } = await makeLeftConflict();
  // A whitespace error is not a marker.
  put(path, "a.txt", "both \n");
  const made = await wt.commit(path, "feat: both\n\nbody");
  assert.deepEqual(made, { head: git(path, "rev-parse", "HEAD"), committed: true });
  assert.equal(git(path, "log", "-1", "--format=%B"), "feat: both\n\nbody\n\n- a.txt\n- c");
  assert.equal(overMain(path), "1");
  assert.equal(git(path, "status", "--porcelain"), "");
  assert.equal(await wt.unresolved(path), undefined);
});

test("a resolution equal to the target returns the branch to the target", async () => {
  const { repo, path } = await makeLeftConflict();
  put(path, "a.txt", "main\n");
  rmSync(join(path, "c"));
  assert.deepEqual(await wt.commit(path, "m"), { head: git(repo, "rev-parse", "main"), committed: false });
  assert.equal(git(path, "status", "--porcelain"), "");
});

test("a signing failure in the commit of a resolution keeps the conflict commit and the edits", async () => {
  const { repo, path } = await makeLeftConflict();
  const head = git(path, "rev-parse", "HEAD");
  put(path, "a.txt", "both\n");
  breakSigning(repo);
  await assert.rejects(wt.commit(path, "m"), signingError);
  assert.equal(git(path, "rev-parse", "HEAD"), head);
  assert.equal(subject(path), UNRESOLVED);
  assert.equal(git(path, "show", ":a.txt"), "both");

  git(repo, "config", "commit.gpgsign", "false");
  assert.equal((await wt.commit(path, "m")).committed, true);
});

test("a rebase past its time limit throws and leaves no rebase open", async () => {
  const { repo, path } = await makeBranch();
  commitFile(path, "c", "c\n");
  commitFile(repo, "b", "b\n");
  const head = git(path, "rev-parse", "HEAD");
  const program = join(mkdtempSync(join(TMP, "sign-")), "gpg");
  writeFileSync(program, "#!/bin/sh\nsleep 3183\n", { mode: 0o755 });
  git(repo, "config", "commit.gpgsign", "true");
  git(repo, "config", "gpg.program", program);

  await assert.rejects(wt.rebase(path, "main", 2_000), /the rebase passed its time limit/);
  assert.ok(!rebaseOpen(path));
  assert.equal(git(path, "rev-parse", "HEAD"), head);
  assert.equal(git(path, "status", "--porcelain"), "");
});

const PATH = process.env.PATH;
const REAL_WT =execFileSync("sh", ["-c", "command -v wt"], { encoding: "utf8" }).trim();

/**
 * Puts a `wt` first on PATH whose n-th rebase runs the shell snippet `calls[n - 1]`; all else goes to the real `wt`.
 * Returns the number of rebases so far.
 */
function fakeWt(t: TestContext, ...calls: string[]) {
  const dir = mkdtempSync(join(TMP, "wt-"));
  const count = join(dir, "count");
  const cases = calls.map((snippet, i) => `${i + 1}) ${snippet} ;;`).join("\n");
  writeFileSync(join(dir, "wt"), `#!/bin/sh
case "$*" in
*"step rebase"*)
echo >> '${count}'
case $(($(wc -l < '${count}'))) in
${cases}
esac ;;
esac
exec '${REAL_WT}' "$@"
`, { mode: 0o755 });
  process.env.PATH = `${dir}:${PATH}`;
  t.after(() => (process.env.PATH = PATH));
  return () => (existsSync(count) ? readFileSync(count, "utf8").length : 0);
}

/** Fails as `wt` does when local changes to `paths` stop a pick. */
const overwritten = (...paths: string[]) =>
  [
    "printf '%s\\n' '✗ Rebase onto main incomplete'",
    "'  error: Your local changes to the following files would be overwritten by merge:'",
    ...paths.map((path) => `'  \t${path}'`),
    "'  Aborting' >&2; exit 2",
  ].join(" ");

/** A rebase that stops with no conflict and stays open, with `a.txt` edited. */
const leftOpen = (path: string) =>
  `git -C '${path}' rebase -x false main >/dev/null 2>&1; echo edited >> '${path}/a.txt'`;

function captureStderr(t: TestContext) {
  const logged = t.mock.method(console, "error", () => {});
  return () => logged.mock.calls.map((call) => call.arguments.join(" ")).join("\n");
}

async function makeBehind() {
  const made = await makeBranch();
  commitFile(made.path, "c", "c\n");
  commitFile(made.repo, "b", "b\n");
  return made;
}

test("a rebase that local changes stopped, with none left open, is logged and tried once more", async (t) => {
  const { path } = await makeBehind();
  const stderr = captureStderr(t);
  const calls = fakeWt(t, overwritten("a.txt"));

  assert.equal((await wt.rebase(path, "main")).status, "rebased");
  assert.equal(calls(), 2);
  assert.match(stderr(), /exited 2: ✗ Rebase onto main incomplete/);
  assert.match(stderr(), /^status:\nclean$/m);
  assert.match(stderr(), /^"a\.txt": size 5, mtime \S+, ctime \S+, contents do not differ from the index$/m);
});

test("a rebase that the driver aborts is logged with its changes first, and tried once more", async (t) => {
  const repo = makeRepo();
  const outside = mkdtempSync(join(TMP, "outside-"));
  put(outside, "secret", "secret\n");
  symlinkSync(outside, join(repo, "link"));
  git(repo, "add", "link");
  git(repo, "commit", "-qm", "link");
  const { path } = await wt.ensure(repo, "work", "main");
  commitFile(path, "c", "c\n");
  commitFile(repo, "b", "b\n");
  put(join(path, ".."), "outside", "secret\n");
  const stderr = captureStderr(t);
  const named = overwritten("a.txt", "gone", "../outside", "link/secret", "link");
  const calls = fakeWt(t, `${leftOpen(path)}; ${named}`);

  assert.equal((await wt.rebase(path, "main")).status, "rebased");
  assert.equal(calls(), 2);
  assert.ok(!rebaseOpen(path));
  assert.match(stderr(), /^ M a\.txt$/m);
  assert.match(stderr(), /^"a\.txt": size 12, mtime \S+, ctime \S+, contents differ from the index$/m);
  assert.match(stderr(), /^"gone": unavailable$/m);
  assert.match(stderr(), /^"\.\.\/outside": outside the worktree, not inspected$/m);
  assert.match(stderr(), /^"link\/secret": outside the worktree, not inspected$/m);
  assert.match(stderr(), /^"link": size \d+, .*, contents unavailable$/m);
});

test("a rebase that local changes stop twice fails after the second run", async (t) => {
  captureStderr(t);
  for (const open of [false, true]) {
    const { path } = await makeBehind();
    const head = git(path, "rev-parse", "HEAD");
    const failure = open ? `${leftOpen(path)}; ${overwritten("a.txt")}` : overwritten("a.txt");
    const calls = fakeWt(t, failure, failure);

    await assert.rejects(wt.rebase(path, "main"), WtError);
    assert.equal(calls(), 2);
    assert.ok(!rebaseOpen(path));
    assert.equal(git(path, "rev-parse", "HEAD"), head);
  }
});

test("a conflict is returned after a retry, and at once without one", async (t) => {
  captureStderr(t);
  for (const [failures, runs] of [[[overwritten("a.txt")], 2], [[], 1]] as const) {
    const { path } = await makeConflict();
    const calls = fakeWt(t, ...failures);

    assert.deepEqual(await wt.rebase(path, "main"), { status: "conflict", files: ["a.txt"] });
    assert.equal(calls(), runs);
    assert.ok(!rebaseOpen(path));
  }
});

const noRetry: [string, (repo: string, path: string) => string][] = [
  ["a tracked file is left changed", (_, path) => `echo x >> '${path}/a.txt'`],
  ["an untracked file is left, which the configuration hides", (repo, path) => {
    git(repo, "config", "status.showUntrackedFiles", "no");
    return `touch '${path}/stray'`;
  }],
  ["HEAD has moved", (_, path) => `git -C '${path}' commit -q --allow-empty -m moved`],
];

for (const [name, leave] of noRetry) {
  test(`a rebase that local changes stopped is not tried again when ${name}`, async (t) => {
    const { repo, path } = await makeBehind();
    captureStderr(t);
    const calls = fakeWt(t, `${leave(repo, path)}; ${overwritten("a.txt")}`);

    await assert.rejects(wt.rebase(path, "main"), WtError);
    assert.equal(calls(), 1);
  });
}

test("a rebase that was open before is neither aborted nor tried again", async (t) => {
  const { path } = await makeBehind();
  assert.throws(() => git(path, "rebase", "-x", "false", "main"));
  captureStderr(t);
  const calls = fakeWt(t, overwritten("a.txt"));

  await assert.rejects(wt.rebase(path, "main"), WtError);
  assert.equal(calls(), 1);
  assert.ok(rebaseOpen(path));
});

test("another failure of a rebase is neither logged nor tried again", async (t) => {
  const { path } = await makeBehind();
  const stderr = captureStderr(t);
  const calls = fakeWt(t, "echo 'error: Your local changes would be overwritten by checkout:' >&2; exit 2");

  await assert.rejects(wt.rebase(path, "main"), WtError);
  assert.equal(calls(), 1);
  assert.equal(stderr(), "");
});

test("a retry has only the time that is left", async (t) => {
  const { path } = await makeBehind();
  captureStderr(t);
  const calls = fakeWt(t, `sleep 1; ${overwritten("a.txt")}`, "exec sleep 3184");

  await assert.rejects(wt.rebase(path, "main", 5_000), (error: Error) => {
    const seconds = Number(/the rebase passed its time limit of ([\d.]+) seconds/.exec(error.message)?.[1]);
    return seconds > 0 && seconds < 5;
  });
  assert.equal(calls(), 2);
  assert.ok(!rebaseOpen(path));
});

test("a signing failure in commit or rebase is a WtError that says so", async () => {
  const { repo, path } = await makeBranch();
  breakSigning(repo);
  put(path, "c", "c\n");
  await assert.rejects(wt.commit(path, "m"), signingError);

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
  await wt.fastForward(path, "main");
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

test("a moved file is one rename in the diff and two changed paths", async () => {
  const { path } = await makeBranch();
  mkdirSync(join(path, "dir"));
  git(path, "mv", "a.txt", "dir/a.txt");
  git(path, "commit", "-qm", "move");
  const diff = await wt.diff(path, "main");
  assert.match(diff, /^rename from a\.txt$/m);
  assert.match(diff, /^rename to dir\/a\.txt$/m);
  assert.doesNotMatch(diff, /^[-+]base$/m);
  assert.deepEqual(await wt.changedPaths(path, "main"), ["a.txt", "dir/a.txt"]);
});

test("a submodule has its own header in the diff, whatever diff.submodule says", async () => {
  const { repo, path } = await makeBranch();
  git(repo, "config", "diff.submodule", "log");
  git(path, "update-index", "--add", "--cacheinfo", `160000,${git(path, "rev-parse", "HEAD")},sub`);
  git(path, "commit", "-qm", "submodule");
  assert.match(await wt.diff(path, "main"), /^diff --git a\/sub b\/sub$/m);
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

test("without project hooks, the owner's hooks run and the repository's do not", async (t) => {
  const own = join(TMP, "own-hook");
  const theirs = join(TMP, "project-hook");
  const repo = makeRepo(`pre-start = "touch '${theirs}'"\npost-start = "touch '${theirs}'"\n`);
  writeFileSync(process.env.WORKTRUNK_CONFIG_PATH!, `pre-start = "touch '${own}'"\n`);
  t.after(() => rmSync(process.env.WORKTRUNK_CONFIG_PATH!, { force: true }));
  await wt.ensure(repo, "work", "main", { projectHooks: false });
  assert.ok(existsSync(own));
  assert.ok(!existsSync(theirs));
});

test("without project hooks, having no hooks at all is no error", async () => {
  for (const repo of [makeRepo(), makeRepo(`pre-start = "exit 9"\n`)]) {
    const { path } = await wt.ensure(repo, "work", "main", { projectHooks: false });
    assert.ok(existsSync(path));
  }
});

test("a failed pre-start makes ensure throw", async () => {
  const repo = makeRepo(`pre-start = "exit 9"\n`);
  await assert.rejects(wt.ensure(repo, "work", "main"), (e) => e instanceof WtError && /exit code 9/.test(e.message));
});

const EVENTS = [
  "applypatch-msg", "pre-applypatch", "post-applypatch", "pre-commit", "pre-merge-commit", "prepare-commit-msg",
  "commit-msg", "post-commit", "pre-rebase", "post-checkout", "post-merge", "post-rewrite", "pre-push", "pre-receive",
  "update", "proc-receive", "post-receive", "post-update", "push-to-checkout", "reference-transaction",
  "post-index-change", "pre-auto-gc",
];

/** A program in `dir` under `name` that records that it ran. */
function hookScript(dir: string, name: string, marker: string) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\necho ${name} >> '${marker}'\n`, { mode: 0o755 });
  return path;
}

const hookScripts = (dir: string, marker: string) => EVENTS.forEach((event) => hookScript(dir, event, marker));

/** Each way in which a repository's or the owner's configuration can make Git run a program. */
const hookSetups: [string, (repo: string, marker: string, outside: string) => void][] = [
  ["the repository's hooks folder", (repo, marker) => hookScripts(join(repo, ".git/hooks"), marker)],
  ["core.hooksPath inside the worktree", (repo, marker) => {
    hookScripts(join(repo, ".hooks"), marker);
    git(repo, "add", ".hooks");
    git(repo, "commit", "-qm", "hooks");
    git(repo, "config", "core.hooksPath", ".hooks");
  }],
  ["core.hooksPath of the owner's configuration", (_, marker, outside) => {
    hookScripts(outside, marker);
    git(outside, "config", "--global", "core.hooksPath", outside);
  }],
  ["core.fsmonitor", (repo, marker, outside) => {
    git(repo, "config", "core.fsmonitor", hookScript(outside, "fsmonitor", marker));
  }],
  ["a hook declared in the configuration", (repo, marker, outside) => {
    git(repo, "config", "hook.marker.command", `'${hookScript(outside, "configured", marker)}'`);
    for (const event of EVENTS) git(repo, "config", "--add", "hook.marker.event", event);
  }],
];

for (const [name, install] of hookSetups) {
  test(`no Git call of the driver runs a program of ${name}`, async (t) => {
    const repo = makeRepo();
    const outside = mkdtempSync(join(TMP, "hooks-"));
    const marker = join(outside, "ran");
    t.after(() => rmSync(process.env.GIT_CONFIG_GLOBAL!, { force: true }));
    install(repo, marker, outside);

    // The control: Git itself does run it.
    rmSync(marker, { force: true });
    git(repo, "commit", "-qm", "control", "--allow-empty");
    if (!existsSync(marker) && name === "a hook declared in the configuration") {
      return t.skip("this Git runs no hooks that the configuration declares");
    }
    assert.ok(existsSync(marker));

    // The test's own Git calls run the programs, so the marker is cleared just before each call of the driver.
    const quietly = async <T>(call: () => Promise<T>): Promise<T> => {
      rmSync(marker, { force: true });
      const result = await call();
      assert.equal(existsSync(marker) ? readFileSync(marker, "utf8") : "", "");
      return result;
    };
    const { path } = await quietly(() => wt.ensure(repo, "work", "main"));
    put(path, "c", "c\n");
    await quietly(() => wt.commit(path, "c"));
    commitFile(path, "a.txt", "branch\n");
    commitFile(repo, "a.txt", "main\n");
    assert.equal((await quietly(() => wt.rebase(path, "main"))).status, "conflict");
    await quietly(() => wt.leaveConflict(path, "main"));
    put(path, "a.txt", "both\n");
    await quietly(() => wt.commit(path, "both"));
    commitFile(repo, "b", "b\n");
    assert.equal((await quietly(() => wt.rebase(path, "main"))).status, "rebased");
    assert.equal((await quietly(() => wt.fastForward(path, "main"))).status, "merged");
  });
}

test("a creation hook keeps the owner's Git configuration", async () => {
  const marker = join(TMP, "config-count");
  const repo = makeRepo(`pre-start = "echo \${GIT_CONFIG_COUNT-unset} > '${marker}'"\n`);
  await wt.ensure(repo, "work", "main");
  assert.equal(readFileSync(marker, "utf8"), "unset\n");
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
  commitFile(path, "c", "c\n");
  assert.equal((await wt.fastForward(path, "main")).status, "merged");
  assert.equal((await wt.remove(repo, "work")).removed, true);
  await sleep(1000); // post-* hooks run in the background
  assert.ok(!existsSync(marker));
});
