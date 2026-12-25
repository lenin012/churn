import { execFile } from "node:child_process";

export type Run = { code: number; stdout: string; stderr: string };

export function exec(file: string, args: string[], env: Record<string, string> = {}): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { env: { ...process.env, ...env } }, (error, stdout, stderr) => {
      // A string code (ENOENT) or a signal means the program never gave an exit status.
      if (error && typeof error.code !== "number") return reject(error);
      resolve({ code: Number(error?.code ?? 0), stdout, stderr });
    });
    child.stdin?.end();
  });
}

export class WtError extends Error {
  exitCode: number;
  stderr: string;
  conflict: boolean;

  constructor(args: string[], run: Run, conflict = false) {
    super(`wt ${args.join(" ")} exited ${run.code}: ${run.stderr.trim()}`);
    this.exitCode = run.code;
    this.stderr = run.stderr;
    this.conflict = conflict;
  }
}

async function wtJson(repo: string, args: string[], env?: Record<string, string>): Promise<any> {
  const full = ["-C", repo, ...args, "--format", "json", "-y"];
  const run = await exec("wt", full, env);
  if (run.code !== 0) throw new WtError(full, run);
  return JSON.parse(run.stdout);
}

export type Worktree = {
  branch: string | null;
  path: string;
  head: string | null;
  dirty: boolean;
  ahead: number;
  behind: number;
  wouldConflict: boolean;
  operation: string | null;
  stale: boolean;
};

async function rows(repo: string, ...flags: string[]): Promise<any[]> {
  const envelope = await wtJson(repo, ["list", ...flags]);
  if (envelope.schema !== 2) throw new Error(`unknown wt list schema ${envelope.schema}`);
  return envelope.items;
}

export async function list(repo: string): Promise<Worktree[]> {
  return (await rows(repo))
    .filter((row) => row.worktree)
    .map((row) => {
      const changes = row.worktree.changes;
      return {
        branch: row.branch,
        path: row.worktree.path,
        head: row.head?.sha ?? null,
        dirty: ["staged", "modified", "untracked", "renamed", "deleted", "conflicted"].some((key) => changes?.[key]),
        // wt omits default_branch on the default branch itself.
        ahead: row.default_branch?.ahead ?? 0,
        behind: row.default_branch?.behind ?? 0,
        wouldConflict: row.default_branch?.merge_conflicts ?? false,
        operation: row.worktree.operation ?? null,
        stale: Boolean(row.worktree.prunable),
      };
    });
}

const findBranch = async (repo: string, branch: string) =>
  (await rows(repo, "--branches")).find((row) => row.branch === branch);

/** `base` is used only when the branch does not exist yet. */
export async function ensureWorktree(repo: string, branch: string, base: string): Promise<string> {
  const row = await findBranch(repo, branch);
  if (row?.worktree?.prunable) {
    await wtJson(repo, ["remove", branch, "--no-delete-branch", "--foreground"]);
  }
  const create = row ? [branch] : ["--create", branch, "--base", base];
  return (await wtJson(repo, ["switch", ...create, "--no-cd"])).path;
}

/**
 * Merges and keeps the worktree; call `remove` afterwards. wt's own removal during
 * a merge runs in the background, so the directory can outlive the call.
 * `message` is used only if wt has to commit or squash.
 */
export async function merge(repo: string, branch: string, target: string, message: string): Promise<void> {
  const args = [
    "merge", target, "--branch", branch, "--no-remove",
    "--config-set", `commit.generation.command='cat >/dev/null; printf %s "$WT_COMMIT_MESSAGE"'`,
  ];
  const rebasing = async () => (await list(repo)).find((w) => w.branch === branch && w.operation === "rebase");
  const alreadyRebasing = await rebasing();
  try {
    await wtJson(repo, args, { WT_COMMIT_MESSAGE: message });
  } catch (error) {
    const stopped = !alreadyRebasing && (await rebasing());
    if (!stopped || !(error instanceof WtError)) throw error;
    // wt has no abort command, and it leaves a conflicting rebase open.
    const abort = await exec("git", ["-C", stopped.path, "rebase", "--abort"]);
    if (abort.code !== 0) throw new Error(`git rebase --abort failed: ${abort.stderr}`, { cause: error });
    error.conflict = true;
    throw error;
  }
}

export type Removal = "absent" | "deleted" | "retained_unmerged";

/** An unmerged branch is kept (its worktree still goes) unless `deleteUnmerged`. */
export async function remove(
  repo: string,
  branch: string,
  options: { discardChanges?: boolean; deleteUnmerged?: boolean } = {},
): Promise<Removal> {
  if (!(await findBranch(repo, branch))) return "absent";
  const args = ["remove", branch, "--foreground"];
  if (options.discardChanges) args.push("--force");
  if (options.deleteUnmerged) args.push("--force-delete");
  const [result] = await wtJson(repo, args);
  if (result.branch_outcome !== "deleted" && result.branch_outcome !== "retained_unmerged") {
    throw new Error(`unexpected wt branch_outcome ${result.branch_outcome}`);
  }
  return result.branch_outcome;
}
