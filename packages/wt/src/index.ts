import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { WtError, type Worktree, type WtDriver } from "@sf/contracts";

type Run = { code: number; stdout: string; stderr: string; failure: () => WtError };

function run(file: "wt" | "git", args: string[], env: Record<string, string> = {}): Promise<Run> {
  return new Promise((resolve, reject) => {
    const options = { env: { ...process.env, ...env }, maxBuffer: Infinity };
    const child = execFile(file, args, options, (error, stdout, stderr) => {
      // A string code (ENOENT) or a signal means the program never gave an exit status.
      if (error && typeof error.code !== "number") return reject(error);
      const code = Number(error?.code ?? 0);
      const failure = () => new WtError(`${file} ${args.join(" ")} exited ${code}: ${stderr.trim()}`, code, stderr);
      resolve({ code, stdout, stderr, failure });
    });
    child.stdin?.end();
  });
}

async function output(file: "wt" | "git", args: string[], env?: Record<string, string>): Promise<string> {
  const result = await run(file, args, env);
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
async function create(repo: string, branch: string, base: string) {
  const { path } = await wtJson(repo, ["switch", "--create", branch, "--base", base, "--no-cd", "--no-hooks"]);
  for (const hook of ["pre-start", "post-start"]) {
    await output("wt", ["-C", path, "hook", hook, `--base=${base}`, "-y"]);
  }
}

async function ensure(repo: string, branch: string, base: string): Promise<Worktree> {
  const row = await findRow(repo, branch);
  if (row?.worktree?.prunable) {
    await wtJson(repo, ["remove", branch, "--no-delete-branch", "--foreground", "--no-hooks"]);
  }
  if (row) await wtJson(repo, ["switch", branch, "--no-cd", "--no-hooks"]);
  else await create(repo, branch, base);
  const worktree = await find(repo, branch);
  if (!worktree) throw new Error(`wt made no worktree for ${branch}`);
  return worktree;
}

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

async function commit(worktree: string, message: string) {
  const committed = (await git(worktree, "status", "--porcelain", "--untracked-files=normal")) !== "";
  if (committed) {
    const { args, env } = withMessage(message);
    await output("wt", wtArgs(worktree, ["step", "commit", "--stage", "all", "--no-hooks", ...args]), env);
  }
  return { head: await head(worktree), committed };
}

async function isRebasing(worktree: string): Promise<boolean> {
  const paths = await git(
    worktree, "rev-parse", "--path-format=absolute", "--git-path", "rebase-merge", "--git-path", "rebase-apply",
  );
  return paths.trim().split("\n").some((path) => existsSync(path));
}

const rebase: WtDriver["rebase"] = async (worktree, target) => {
  const wasRebasing = await isRebasing(worktree);
  const before = await head(worktree);
  const result = await run("wt", wtArgs(worktree, ["step", "rebase", target]));
  if (result.code === 0) {
    const after = await head(worktree);
    return { status: after === before ? "unchanged" : "rebased", head: after };
  }
  // A rebase that was open before this call belongs to someone else.
  if (wasRebasing || !(await isRebasing(worktree))) throw result.failure();
  const files = (await git(worktree, "diff", "--name-only", "-z", "--diff-filter=U")).split("\0").filter(Boolean);
  // wt has no abort command, and it leaves a stopped rebase open.
  await git(worktree, "rebase", "--abort");
  // A rebase also stops when git cannot sign a commit.
  if (files.length === 0) throw result.failure();
  return { status: "conflict", files };
};

const merge: WtDriver["merge"] = async (repo, branch, target, message) => {
  // wt squashes before it notices a moved target, so look first.
  if (!(await isAncestor(repo, target, branch))) return { status: "target_moved" };
  const { args, env } = withMessage(message);
  const flags = ["--branch", branch, "--no-rebase", "--no-remove", "--no-hooks", "--stage", "all"];
  const result = await run("wt", wtArgs(repo, ["merge", target, ...flags, ...args]), env);
  if (result.code === 0 && JSON.parse(result.stdout).merged) {
    return { status: "merged", targetHead: (await resolve(repo, `refs/heads/${target}`))! };
  }
  if (!(await isAncestor(repo, target, branch))) return { status: "target_moved" };
  // 5: git could not commit, for example because signing failed.
  if (result.code === 5) throw result.failure();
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
  git(worktree, "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", ...flags, `${base}...HEAD`, "--");

export const wtDriver: WtDriver = {
  ensure,
  find,
  commit,
  rebase,
  merge,
  remove,
  resolve,
  isAncestor,
  changedPaths: async (worktree, base) =>
    (await diffSince(worktree, base, "--name-only", "-z")).split("\0").filter(Boolean),
  diff: (worktree, base) => diffSince(worktree, base),
};
