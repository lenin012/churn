import { spawn } from "node:child_process";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve as resolvePath, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { WtError, type Unresolved, type Worktree, type WtDriver } from "@churn/contracts";

const COMMIT_LIMIT_MS = 120_000;
const SNAPSHOT_LIMIT_MS = 10_000;
const KILL_GRACE_MS = 1_000;
const UNRESOLVED = "churn: unresolved";

type Run = { code: number; stdout: string; stderr: string; failure: () => WtError };

// The events are repeated in packages/cli/src/order-git.ts, as neither package exports them to the other.
const EVENTS = [
  "applypatch-msg", "pre-applypatch", "post-applypatch", "pre-commit", "pre-merge-commit", "prepare-commit-msg",
  "commit-msg", "post-commit", "pre-rebase", "post-checkout", "post-merge", "post-rewrite", "pre-push", "pre-receive",
  "update", "proc-receive", "post-receive", "post-update", "push-to-checkout", "reference-transaction",
  "post-index-change", "pre-auto-gc",
];

// `core.fsmonitor` can name a program, and newer Git runs hooks that the configuration declares.
const NO_HOOKS = [
  ["core.hooksPath", "/dev/null"],
  ["core.fsmonitor", "false"],
  ...EVENTS.map((event) => [`hook.${event}.enabled`, "false"]),
];

/** The settings in the environment, after any that are there, so that the Git which `wt` starts gets them too. */
function withoutHooks(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const first = Number(env.GIT_CONFIG_COUNT) || 0;
  const pairs = NO_HOOKS.flatMap(([key, value], i) => [
    [`GIT_CONFIG_KEY_${first + i}`, key],
    [`GIT_CONFIG_VALUE_${first + i}`, value],
  ]);
  return { ...env, ...Object.fromEntries(pairs), GIT_CONFIG_COUNT: String(first + NO_HOOKS.length) };
}

function run(
  file: "wt" | "git",
  args: string[],
  env: Record<string, string> = {},
  limitMs?: number,
  what = "the commit", // names a limited command in the error of its limit
  ownerSetup = false, // the owner's setup keeps the Git hooks
): Promise<Run> {
  const inherited = { ...process.env, ...env };
  return new Promise((resolve, reject) => {
    // A limited command gets its own process group, so that all it started can be stopped with it.
    const detached = limitMs !== undefined;
    const child = spawn(file, args, {
      env: ownerSetup ? inherited : withoutHooks(inherited),
      stdio: ["ignore", "pipe", "pipe"],
      detached,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));

    const signalGroup = (signal: NodeJS.Signals) => {
      try {
        process.kill(-child.pid!, signal);
      } catch (error) {
        if (!["ESRCH", "EPERM"].includes((error as NodeJS.ErrnoException).code!)) throw error;
      }
    };
    // A signal to the caller's group no longer reaches the command, so pass it on.
    const abandon = () => {
      signalGroup("SIGTERM");
      process.exit(1);
    };
    const signals = ["SIGHUP", "SIGTERM", "SIGINT"] as const;
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    const cleanup = () => {
      clearTimeout(timer);
      for (const signal of signals) process.off(signal, abandon);
    };
    const expire = () => {
      timedOut = true;
      // SIGTERM first, so that git can remove its lock files.
      signalGroup("SIGTERM");
      timer = setTimeout(() => {
        signalGroup("SIGKILL");
        cleanup();
        // A process that left the group may still hold the pipes.
        child.stdout.destroy();
        child.stderr.destroy();
        reject(new Error(
          `${what} passed its time limit of ${limitMs! / 1000} seconds and was stopped; a signing prompt may have been waiting`,
        ));
      }, KILL_GRACE_MS);
    };
    if (limitMs !== undefined && child.pid !== undefined) {
      // A caller that already listens for a signal has its own answer to it, and goes on.
      for (const signal of signals.filter((signal) => process.listenerCount(signal) === 0)) process.on(signal, abandon);
      timer = setTimeout(expire, Math.min(limitMs, 2 ** 31 - 1));
    }

    child.on("error", (error) => {
      cleanup();
      reject(error);
    });
    child.on("close", (code, signal) => {
      if (timedOut) return; // the SIGKILL is still to come
      cleanup();
      // Without a code the program never gave an exit status.
      if (code === null) return reject(new Error(`${file} ${args.join(" ")} was killed by ${signal}`));
      const failure = () => new WtError(`${file} ${args.join(" ")} exited ${code}: ${stderr.trim()}`, code, stderr);
      resolve({ code, stdout, stderr, failure });
    });
  });
}

async function output(file: "wt" | "git", args: string[], env?: Record<string, string>, limitMs?: number): Promise<string> {
  const result = await run(file, args, env, limitMs);
  if (result.code !== 0) throw result.failure();
  return result.stdout;
}

const git = (dir: string, ...args: string[]) => output("git", ["-C", dir, ...args]);

const wtArgs = (dir: string, args: string[]) => ["-C", dir, ...args, "--format", "json", "-y"];

const wtJson = async (dir: string, args: string[]) => JSON.parse(await output("wt", wtArgs(dir, args)));

/** Arguments and environment that make wt commit with `message`. */
const withMessage = (message: string) => ({
  args: ["--config-set", `commit.generation.command='cat >/dev/null; printf %s "$WT_COMMIT_MESSAGE"'`],
  env: { WT_COMMIT_MESSAGE: message },
});

async function findRow(repo: string, branch: string) {
  const list = await wtJson(repo, ["list", "--branches"]);
  if (list.schema !== 2) throw new Error(`unknown wt list schema ${list.schema}`);
  return list.items.find((row: any) => row.branch === branch);
}

async function find(repo: string, branch: string): Promise<Worktree | undefined> {
  const row = await findRow(repo, branch);
  if (!row?.worktree || row.worktree.prunable) return undefined;
  const changes = row.worktree.changes;
  const dirty = ["staged", "modified", "untracked", "renamed", "deleted", "conflicted"].some((key) => changes[key]);
  return { branch, path: row.worktree.path, head: row.head.sha, dirty };
}

/**
 * `wt switch` reads hooks from the worktree it is called in, which may be on any
 * branch or hold uncommitted edits. So wt creates without hooks, and the creation
 * hooks then run inside the new worktree, where their text comes from `base`.
 */
async function create(repo: string, branch: string, base: string, projectHooks: boolean) {
  const { path } = await wtJson(repo, ["switch", "--create", branch, "--base", base, "--no-cd", "--no-hooks"]);
  // wt's filter for the hooks of the owner's config, without the repository's.
  const filter = projectHooks ? [] : ["user:"];
  for (const hook of ["pre-start", "post-start"]) {
    const args = ["-C", path, "hook", hook, ...filter, `--base=${base}`, "-y"];
    const result = await run("wt", args, {}, undefined, undefined, true);
    if (result.code !== 0) throw result.failure();
  }
}

const ensure: WtDriver["ensure"] = async (repo, branch, base, { projectHooks = true } = {}) => {
  const row = await findRow(repo, branch);
  if (row?.worktree?.prunable) {
    await wtJson(repo, ["remove", branch, "--no-delete-branch", "--foreground", "--no-hooks"]);
  }
  if (row) await wtJson(repo, ["switch", branch, "--no-cd", "--no-hooks"]);
  else await create(repo, branch, base, projectHooks);
  const worktree = await find(repo, branch);
  if (!worktree) throw new Error(`wt made no worktree for ${branch}`);
  return worktree;
};

async function resolve(repo: string, ref: string): Promise<string | undefined> {
  const result = await run("git", ["-C", repo, "rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]);
  if (result.code === 1) return undefined;
  if (result.code !== 0) throw result.failure();
  return result.stdout.trim();
}

async function head(worktree: string): Promise<string> {
  return (await git(worktree, "rev-parse", "HEAD")).trim();
}

async function isAncestor(repo: string, ancestor: string, descendant: string): Promise<boolean> {
  const result = await run("git", ["-C", repo, "merge-base", "--is-ancestor", ancestor, descendant]);
  if (result.code > 1) throw result.failure();
  return result.code === 0;
}

async function unresolved(worktree: string): Promise<Unresolved | undefined> {
  const [subject, body] = (await git(worktree, "log", "-1", "--format=%s%x00%b")).split("\0");
  return subject === UNRESOLVED ? JSON.parse(body!) : undefined;
}

const leaveConflict: WtDriver["leaveConflict"] = async (worktree, target) => {
  const subjects = (await git(worktree, "log", "--reverse", "--format=%s", `${target}..HEAD`)).split("\n").filter(Boolean);
  // The worker's brief says which side of a marker is which, so no other marker style may come from the config.
  const merged = await run("git", [
    "-C", worktree, "-c", "merge.conflictStyle=merge", "merge-tree", "--write-tree", "--name-only", "-z", target, "HEAD",
  ]);
  if (merged.code > 1) throw merged.failure();
  // The tree, the conflicted files, an empty field, then git's messages among their paths and types.
  const [tree, ...fields] = merged.stdout.split("\0");
  const end = fields.indexOf("");
  const conflict = {
    files: fields.slice(0, end),
    notes: fields.slice(end + 1).filter((field) => /^CONFLICT .*: /.test(field)).map((note) => note.trim()),
    subjects,
  };
  const made = await git(
    worktree, "commit-tree", tree!, "-p", `${target}^{commit}`, "-m", UNRESOLVED, "-m", JSON.stringify(conflict),
  );
  await git(worktree, "reset", "--hard", made.trim());
  return conflict;
};

async function assertNoMarkers(worktree: string, files: string[]) {
  const result = await run("git", ["-C", worktree, "diff", "--cached", "--check", "HEAD^", "--", ...files]);
  // 2 also stands for whitespace errors, so the text tells them apart.
  if (result.code !== 0 && result.code !== 2) throw result.failure();
  // Git also reports a lone `=======`, which may underline a heading, and it does not print the line.
  const marked = new Set<string>();
  for (const [, file, number] of result.stdout.matchAll(/^(.+):(\d+): leftover conflict marker$/gm)) {
    const lines = (await git(worktree, "cat-file", "blob", `:0:${file}`)).split("\n");
    if (/^(<{7}|>{7})/.test(lines[Number(number) - 1]!)) marked.add(file!);
  }
  if (marked.size) throw new Error(`conflict markers are left in ${[...marked].join(", ")}`);
}

/** Turns the commit that `leaveConflict` made, and the worker's resolution, into one commit. */
async function finishConflict(worktree: string, { files, subjects }: Unresolved, message: string, limitMs: number) {
  await git(worktree, "add", "-A");
  // Without a path after it, `--` would mean every file.
  if (files.length) await assertNoMarkers(worktree, files);
  const same = await run("git", ["-C", worktree, "diff", "--cached", "--quiet", "HEAD^"]);
  if (same.code > 1) throw same.failure();
  if (same.code === 0) {
    await git(worktree, "reset", "--hard", "HEAD^");
    return { head: await head(worktree), committed: false };
  }
  const replaced = subjects.map((subject) => `- ${subject}`).join("\n");
  await output("git", ["-C", worktree, "commit", "--amend", "-m", message, "-m", replaced], {}, limitMs);
  return { head: await head(worktree), committed: true };
}

async function commit(worktree: string, message: string | ((conflict: boolean) => string), limitMs = COMMIT_LIMIT_MS) {
  const conflict = await unresolved(worktree);
  const resolveMessage = (conflict: boolean) => typeof message === "string" ? message : message(conflict);
  if (conflict) return finishConflict(worktree, conflict, resolveMessage(true), limitMs);
  const committed = (await observe(worktree, limitMs, "status", "--porcelain", "--untracked-files=normal")) !== "";
  if (committed) {
    const { args, env } = withMessage(resolveMessage(false));
    await output("wt", wtArgs(worktree, ["step", "commit", "--stage", "all", "--no-hooks", ...args]), env, limitMs);
  }
  return { head: await head(worktree), committed };
}

async function isRebasing(worktree: string): Promise<boolean> {
  const paths = await git(
    worktree, "rev-parse", "--path-format=absolute", "--git-path", "rebase-merge", "--git-path", "rebase-apply",
  );
  return paths.trim().split("\n").some((path) => existsSync(path));
}

/** The files that Git names when local changes stop a pick, or `undefined` for any other failure. */
function overwrittenPaths(stderr: string): string[] | undefined {
  const lines = stripVTControlCharacters(stderr).split("\n");
  const at = lines.findIndex((line) => line.includes("Your local changes to the following files would be overwritten by merge:"));
  if (at < 0) return undefined;
  const paths: string[] = [];
  // wt indents what Git printed.
  for (const line of lines.slice(at + 1)) {
    const path = /^ *\t(.+)$/.exec(line)?.[1];
    if (path === undefined) break;
    paths.push(path);
  }
  return paths;
}

/** A read that leaves the index alone: a plain `status` may rewrite it. */
const observe = (worktree: string, limitMs: number, ...args: string[]) =>
  output("git", ["--no-optional-locks", "-C", worktree, ...args], {}, limitMs);

const status = (worktree: string, limitMs: number) =>
  observe(worktree, limitMs, "status", "--porcelain", "--untracked-files=all");

/** What the worktree and the files that Git named look like. It never throws, and it shows no contents. */
async function snapshot(worktree: string, paths: string[]): Promise<string> {
  // One deadline for all reads, so that a hung one cannot keep the rebase from its abort.
  const deadline = Date.now() + SNAPSHOT_LIMIT_MS;
  const left = () => {
    const ms = deadline - Date.now();
    if (ms <= 0) throw new Error("the snapshot is out of time");
    return ms;
  };

  const contents = async (path: string) => {
    try {
      const entry = await observe(worktree, left(), "--literal-pathspecs", "ls-files", "-s", "-z", "--", path);
      const staged = /^\d+ ([0-9a-f]+) 0\t/.exec(entry)?.[1];
      if (!staged) return "contents unavailable";
      const hash = (await observe(worktree, left(), "hash-object", "--", path)).trim();
      return hash === staged ? "contents do not differ from the index" : "contents differ from the index";
    } catch {
      return "contents unavailable";
    }
  };

  const evidence = async (path: string) => {
    try {
      const root = realpathSync(worktree);
      const outside = (full: string) => {
        const from = relative(root, full);
        return from === ".." || from.startsWith(`..${sep}`) || isAbsolute(from);
      };
      let full = resolvePath(root, path);
      // The parent may be a symlink that leads out, so its real path counts too.
      if (!outside(full)) full = join(realpathSync(dirname(full)), basename(full));
      if (outside(full)) return "outside the worktree, not inspected";
      const stat = lstatSync(full);
      const times = `mtime ${stat.mtime.toISOString()}, ctime ${stat.ctime.toISOString()}`;
      return `size ${stat.size}, ${times}, ${stat.isFile() ? await contents(path) : "contents unavailable"}`;
    } catch {
      return "unavailable";
    }
  };

  let changes: string;
  try {
    changes = (await status(worktree, left())).trimEnd() || "clean";
  } catch {
    changes = "unavailable";
  }
  const lines = ["status:", changes];
  for (const path of paths) lines.push(`${JSON.stringify(path)}: ${await evidence(path)}`);
  return lines.join("\n");
}

/** Whether no rebase is open and nothing differs from `before`. A read that fails is a no. */
async function isUntouched(worktree: string, before: string, limitMs: number): Promise<boolean> {
  try {
    if ((await isRebasing(worktree)) || (await head(worktree)) !== before) return false;
    return (await status(worktree, limitMs)) === "";
  } catch {
    return false;
  }
}

const rebase: WtDriver["rebase"] = async (worktree, target, limitMs = COMMIT_LIMIT_MS) => {
  const wasRebasing = await isRebasing(worktree);
  const before = await head(worktree);
  const deadline = Date.now() + limitMs;
  // At most one retry, within the one time limit.
  for (let first = true, left = limitMs; ; first = false) {
    let result: Run;
    try {
      result = await run("wt", wtArgs(worktree, ["step", "rebase", target]), {}, left, "the rebase");
    } catch (error) {
      if (!wasRebasing && (await isRebasing(worktree))) await git(worktree, "rebase", "--abort");
      throw error;
    }
    if (result.code === 0) {
      const after = await head(worktree);
      return { status: after === before ? "unchanged" : "rebased", head: after };
    }
    const overwritten = overwrittenPaths(result.stderr);
    // Before the abort, which would remove the evidence.
    if (overwritten) console.error(`churn: ${result.failure().message}\n${await snapshot(worktree, overwritten)}`);
    // A rebase that was open before this call belongs to someone else.
    if (!wasRebasing && (await isRebasing(worktree))) {
      const files = (await git(worktree, "diff", "--name-only", "-z", "--diff-filter=U")).split("\0").filter(Boolean);
      // wt has no abort command, and it leaves a stopped rebase open.
      await git(worktree, "rebase", "--abort");
      // A rebase also stops when git cannot sign a commit.
      if (files.length) return { status: "conflict", files };
    }
    // The cause may be gone by now, but only a worktree that is as it was is safe to rebase again.
    const retry = overwritten && first && !wasRebasing && deadline > Date.now() &&
      (await isUntouched(worktree, before, deadline - Date.now()));
    left = deadline - Date.now();
    if (!retry || left <= 0) throw result.failure();
    console.error(`churn: retrying the rebase of ${worktree} once`);
  }
};

const fastForward: WtDriver["fastForward"] = async (worktree, target) => {
  const result = await run("wt", wtArgs(worktree, ["step", "push", target]));
  if (result.code === 0) return { status: "merged", targetHead: (await resolve(worktree, `refs/heads/${target}`))! };
  if (!(await isAncestor(worktree, target, "HEAD"))) return { status: "target_moved" };
  return { status: "failed", message: result.failure().message };
};

const remove: WtDriver["remove"] = async (repo, branch) => {
  const row = await findRow(repo, branch);
  if (!row) return { removed: false, branchKept: false };
  const [{ branch_outcome }] = await wtJson(repo, ["remove", branch, "--foreground", "--no-hooks"]);
  if (branch_outcome !== "deleted" && branch_outcome !== "retained_unmerged") {
    throw new Error(`unexpected wt branch_outcome ${branch_outcome}`);
  }
  const branchKept = branch_outcome === "retained_unmerged";
  return { removed: Boolean(row.worktree) || !branchKept, branchKept };
};

const diffSince = (worktree: string, base: string, ...flags: string[]) =>
  git(worktree, "diff", "--no-ext-diff", "--no-textconv", "--no-color", ...flags, `${base}...HEAD`, "--");

export const wtDriver: WtDriver = {
  ensure,
  find,
  commit,
  rebase,
  leaveConflict,
  unresolved,
  fastForward,
  remove,
  resolve,
  isAncestor,
  // A moved file changes both of its paths. The diff shows it as one rename, so that a move adds only its edited lines.
  changedPaths: async (worktree, base) =>
    (await diffSince(worktree, base, "--no-renames", "--name-only", "-z")).split("\0").filter(Boolean),
  // Whatever `diff.submodule` says, a submodule's change has a `diff --git` header like any other.
  diff: (worktree, base) => diffSince(worktree, base, "--find-renames", "--submodule=short"),
};
