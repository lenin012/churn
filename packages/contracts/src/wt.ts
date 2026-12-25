export interface Worktree {
  branch: string;
  path: string;
  head: string; // full SHA
  dirty: boolean;
}

export type RebaseResult =
  | { status: "unchanged" | "rebased"; head: string }
  | { status: "conflict"; files: string[] }; // the driver has aborted the rebase

export type MergeResult =
  | { status: "merged"; targetHead: string }
  | { status: "target_moved" }
  | { status: "failed"; message: string }; // a failed commit, for example signing, throws WtError instead

export class WtError extends Error {
  readonly exitCode: number;
  readonly stderr: string;
  constructor(message: string, exitCode: number, stderr: string) {
    super(message);
    this.exitCode = exitCode;
    this.stderr = stderr;
  }
}

export interface WtDriver {
  /** Creates or adopts. `base` is used, and creation hooks run, only when the branch does not exist. Success does not prove that the hooks ran: a failed creation is adopted by the next call. */
  ensure(repo: string, branch: string, base: string): Promise<Worktree>;
  /** Undefined also when the worktree's directory is gone. */
  find(repo: string, branch: string): Promise<Worktree | undefined>;
  /** Commits everything not ignored. Returns the head, unchanged if there was nothing to commit. A commit that takes longer than `limitMs` (default 2 minutes) is stopped with everything it started, and the call throws. */
  commit(worktree: string, message: string, limitMs?: number): Promise<{ head: string; committed: boolean }>;
  rebase(worktree: string, target: string): Promise<RebaseResult>;
  /** Squash and fast-forward, without rebase or hooks, keeping the worktree. Loose changes would be included: the caller checks that it is clean. */
  merge(repo: string, branch: string, target: string, message: string): Promise<MergeResult>;
  /** Fast-forwards the target to the worktree's head: no commit, squash, rebase, or wt hook. */
  fastForward(worktree: string, target: string): Promise<MergeResult>;
  /** Throws for a dirty worktree. An unmerged branch is kept. `removed` is false when nothing was removed. */
  remove(repo: string, branch: string): Promise<{ removed: boolean; branchKept: boolean }>;
  /** Read-only git. */
  resolve(repo: string, ref: string): Promise<string | undefined>;
  isAncestor(repo: string, ancestor: string, descendant: string): Promise<boolean>;
  /** Both report commits since the merge base, not uncommitted changes. */
  changedPaths(worktree: string, base: string): Promise<string[]>;
  diff(worktree: string, base: string): Promise<string>;
}
