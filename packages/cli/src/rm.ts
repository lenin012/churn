// `churn rm <path>`: deletes one file in a running attempt's worktree, asked for by its worker (ADR 0045).
import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync, unlinkSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { assertAttemptAdmitted } from "./admission.ts";
import type { AttemptRecord } from "./start.ts";

export async function rm(path: string): Promise<void> {
  const runDir = process.env.CHURN_ATTEMPT;
  if (!runDir) throw new Error("`churn rm` works only inside an attempt");
  const record: AttemptRecord = JSON.parse(readFileSync(join(runDir, "attempt.json"), "utf8"));
  console.log(`removed ${await rmInWorktree(path, record.worktree, () => assertAttemptAdmitted(record))}`);
}

/** Returns the deleted path in the worktree. It prints nothing: the action server's stdout carries its protocol. */
export async function rmInWorktree(path: string, root: string, admit: () => Promise<void>): Promise<string> {
  const worktree = realpathSync(root);
  const refuse = (why: string): never => {
    throw new Error(`cannot remove ${path}: ${why}`);
  };
  const first = (file: string) => relative(worktree, file).split(sep)[0]!;

  const absolute = resolve(path);
  if (!existsSync(dirname(absolute))) refuse("it does not exist");
  // Only the parent's links are followed: a link named by the path is itself what gets deleted.
  const file = join(realpathSync(dirname(absolute)), basename(absolute));
  if (first(file) === "..") refuse("it is outside the worktree");
  // macOS file systems usually ignore case.
  if (first(file).toLowerCase() === ".git") refuse("it belongs to git");
  const stats = lstatSync(file, { throwIfNoEntry: false }) ?? refuse("it does not exist");
  if (stats.isDirectory()) refuse("it is a folder");
  if (stats.isSymbolicLink() && first(destination(file) ?? refuse("its links do not end")) === "..") {
    refuse("it is a link that leads outside the worktree");
  }

  await admit();
  unlinkSync(file);
  return relative(worktree, file);
}

/**
 * Where a link leads, whether or not anything is there, or nothing for a loop. `realpathSync` fails on a dangling
 * link, and `resolve` would take a `..` before the link in front of it.
 */
function destination(link: string): string | undefined {
  let at = dirname(link);
  const rest = [basename(link)];
  let followed = 0;
  while (rest.length) {
    const next = join(at, rest.shift()!);
    if (!lstatSync(next, { throwIfNoEntry: false })?.isSymbolicLink()) {
      at = next;
      continue;
    }
    if (++followed > 40) return undefined;
    const target = readlinkSync(next);
    if (isAbsolute(target)) at = sep;
    rest.unshift(...target.split(sep));
  }
  return at;
}
