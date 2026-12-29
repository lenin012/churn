import { execFileSync, type ExecFileSyncOptions, type ExecFileSyncOptionsWithStringEncoding } from "node:child_process";

// The events are repeated in packages/wt/src/index.ts, as neither package exports them to the other.
const EVENTS = [
  "applypatch-msg", "pre-applypatch", "post-applypatch", "pre-commit", "pre-merge-commit", "prepare-commit-msg",
  "commit-msg", "post-commit", "pre-rebase", "post-checkout", "post-merge", "post-rewrite", "pre-push", "pre-receive",
  "update", "proc-receive", "post-receive", "post-update", "push-to-checkout", "reference-transaction",
  "post-index-change", "pre-auto-gc",
];

// `core.fsmonitor` can name a program, and newer Git runs hooks that the configuration declares.
const NO_HOOKS = [
  "core.hooksPath=/dev/null", "core.fsmonitor=false", ...EVENTS.map((event) => `hook.${event}.enabled=false`),
].flatMap((setting) => ["-c", setting]);

/**
 * The paths of the worktree's index and of `base` that match a gitignore-style pattern. Git's own matcher decides.
 */
export function matchedPaths(worktree: string, base: string, patterns: string[]): Set<string> {
  // Without a pattern, `ls-files -i` fails.
  if (!patterns.length) return new Set();
  // `--with-tree` adds the files that the branch deletes, which its index no longer lists.
  const args = ["ls-files", "-c", "-i", "-z", `--with-tree=${base}`, ...patterns.flatMap((pattern) => ["-x", pattern])];
  return new Set(orderGit(["-C", worktree, ...args], { encoding: "utf8", maxBuffer: Infinity }).split("\0"));
}

/** Runs Git without hooks, for calls on an order's worktree, where a worker can change what a hook runs. */
export function orderGit(args: string[], options: ExecFileSyncOptionsWithStringEncoding): string;
export function orderGit(args: string[], options?: ExecFileSyncOptions): Buffer;
export function orderGit(args: string[], options?: ExecFileSyncOptions): string | Buffer {
  return execFileSync("git", [...NO_HOOKS, ...args], options);
}
