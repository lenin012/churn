export interface Worktree {
  branch: string;
  path: string;
  head: string; // full SHA
  dirty: boolean;
}

export type RebaseResult =
  | { status: "unchanged" | "rebased"; head: string }
  | { status: "conflict"; files: string[] }; // the driver has aborted the rebase

/** A conflict that waits in one unsigned commit for a worker to resolve it. */
export interface Unresolved {
  files: string[];
  notes: string[]; // git's own description of each conflict
  subjects: string[]; // of the commits that the one commit replaces
}

export type MergeResult =
  | { status: "merged"; targetHead: string }
  | { status: "target_moved" }
  | { status: "failed"; message: string };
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
  /** Creates or adopts. `base` is used, and creation hooks run, only when the branch does not exist. Success does not prove that the hooks ran: a failed creation is adopted by the next call. With `projectHooks: false`, only the owner's own hooks run, and none of the repository's. */
  ensure(repo: string, branch: string, base: string, options?: { projectHooks?: boolean }): Promise<Worktree>;
  /** Undefined also when the worktree's directory is gone. */
  find(repo: string, branch: string): Promise<Worktree | undefined>;
  /**
   * Commits everything not ignored. On what `leaveConflict` left, it amends that commit instead: it throws while a
   * conflicted file holds a marker, and returns to the target, `committed: false`, if nothing differs from it.
   * Returns the head, unchanged if there was nothing to commit. A commit that takes longer than `limitMs` (default 2 minutes) is stopped with everything it started, and the call throws. */
  commit(worktree: string, message: string | ((conflict: boolean) => string), limitMs?: number): Promise<{ head: string; committed: boolean }>;
  /** Has the time limit of `commit`. Past it, the rebase is aborted and the call throws. */
  rebase(worktree: string, target: string, limitMs?: number): Promise<RebaseResult>;
  /** Puts the branch's whole change on the target as one unsigned commit that holds the conflict markers. */
  leaveConflict(worktree: string, target: string): Promise<Unresolved>;
  /** What `leaveConflict` left, while HEAD is still that commit. */
  unresolved(worktree: string): Promise<Unresolved | undefined>;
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
