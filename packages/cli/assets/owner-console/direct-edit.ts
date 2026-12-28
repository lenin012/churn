// A direct edit (ADR 0077): the exact text of a few files of the checkout, shown as a patch and written as shown.
// Node built-ins only and no UI, so that nothing but the owner's choice stands between `preview` and `apply`.
import { randomUUID } from "node:crypto";
import { chmodSync, linkSync, lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Exec } from "./client.ts";

export interface Edit {
  path: string;
  /** Text that occurs exactly once, or empty to create the file. */
  old: string;
  new: string;
}

export interface Change {
  path: string;
  /** `null` for a new file. */
  before: string | null;
  after: string;
}

const refuse = (path: string, why: string): never => {
  throw new Error(`${JSON.stringify(path)} ${why}`);
};

const stats = (path: string) => lstatSync(path, { throwIfNoEntry: false });

/** Whether `text` can be written and read back as it is. */
const isText = (text: string) => !text.includes("\0") && Buffer.from(text).toString("utf8") === text;

/** The file of `path` in `repo`, after every check on the path and on what is on disk. It may not exist. */
function target(repo: string, path: string): string {
  const parts = path.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..") || /[\\\p{C}]/u.test(path)) {
    refuse(path, "is not a plain path inside the checkout");
  }
  if (parts.some((part) => part.toLowerCase() === ".git")) refuse(path, "is inside .git");
  let at = repo;
  for (const part of parts.slice(0, -1)) {
    at = join(at, part);
    if (!stats(at)?.isDirectory()) refuse(path, "has a parent that is missing or is not a directory");
  }
  const file = join(at, parts.at(-1)!);
  if (stats(file)?.isFile() === false) refuse(path, "is not a regular file");
  return file;
}

/** The text of the file now, or `null` where there is none. */
function current(repo: string, path: string): string | null {
  const file = target(repo, path);
  if (!stats(file)) return null;
  const bytes = readFileSync(file);
  const text = bytes.toString("utf8");
  if (bytes.includes(0) || !Buffer.from(text).equals(bytes)) refuse(path, "is not a UTF-8 text file");
  return text;
}

/** What the edits would make of the files. Only reads. */
export function plan(repo: string, edits: Edit[]): Change[] {
  if (!edits.length) throw new Error("there is no edit");
  const changes = new Map<string, Change>();
  const folded = new Map<string, string>();
  for (const { path, old, new: next } of edits) {
    const other = folded.get(path.toLowerCase());
    if (other !== undefined && other !== path) refuse(path, `differs from ${JSON.stringify(other)} only by letter case`);
    folded.set(path.toLowerCase(), path);
    if (old === next) refuse(path, "has an edit that changes nothing");

    let change = changes.get(path);
    if (old === "") {
      if (change || current(repo, path) !== null) refuse(path, "exists already, so an edit of it needs its old text");
      changes.set(path, { path, before: null, after: next });
      continue;
    }
    if (!change) {
      const before = current(repo, path) ?? refuse(path, "does not exist");
      changes.set(path, change = { path, before, after: before });
    }
    const at = change.after.indexOf(old);
    if (at < 0 || change.after.indexOf(old, at + 1) >= 0) refuse(path, "must hold the old text of an edit exactly once");
    change.after = change.after.slice(0, at) + next + change.after.slice(at + old.length);
  }
  for (const { path, before, after } of changes.values()) {
    if (before === after) refuse(path, "would not change");
    if (before === null && after === "") refuse(path, "would be an empty new file");
    if (!isText(after)) refuse(path, "would not be a UTF-8 text file");
  }
  return [...changes.values()];
}

/** Nothing of a patch may be hidden or move other text on the screen. */
const visible = (text: string) =>
  text.replace(/(?![\n\t])[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu, (character) =>
    `<U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}>`
  ).replaceAll("\t", "⇥ ");

/** The changes of the edits, and the patch that shows them. `folder` is the console's own. */
export async function preview(
  exec: Exec["exec"],
  folder: string,
  repo: string,
  edits: Edit[],
): Promise<{ changes: Change[]; patch: string }> {
  const changes = plan(repo, edits);
  // mkdtemp makes it with mode 0700.
  const dir = mkdtempSync(join(folder, "preview-"));
  try {
    let patch = "";
    for (const [i, { path, before, after }] of changes.entries()) {
      const files = [join(dir, `${i}.before`), join(dir, `${i}.after`)] as const;
      writeFileSync(files[0], before ?? "", { mode: 0o600 });
      writeFileSync(files[1], after, { mode: 0o600 });
      const { stdout, stderr, code, killed } = await exec(
        "git",
        [
          "-c", "core.autocrlf=false", "diff", "--no-index", "--text", "--no-color", "--no-ext-diff", "--no-textconv",
          "-U3", ...files,
        ],
        { cwd: dir, timeout: 30_000 },
      );
      // 1 says that the two differ.
      const at = stdout.search(/^@@/m);
      if (code !== 1 || killed || at < 0) {
        throw new Error(`git could not compare ${path}: ${stderr.trim().split("\n")[0] || `it exited with ${code}`}`);
      }
      patch += `--- ${before === null ? "/dev/null" : `a/${path}`}\n+++ b/${path}\n${stdout.slice(at)}`;
    }
    return { changes, patch: visible(patch) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A temporary file beside `file`, which `temporary` lists from before it exists. */
function stage(temporary: string[], file: string, text: string, mode?: number): string {
  const staged = `${file}.churn-${randomUUID()}`;
  temporary.push(staged);
  writeFileSync(staged, text, { flag: "wx", mode });
  // The umask took bits from the mode.
  if (mode !== undefined) chmodSync(staged, mode);
  return staged;
}

/**
 * Writes the changes, all or none as far as it can. Synchronous, so that nothing of this process runs between the
 * checks and the writes. `written` names the files that hold the new text afterwards.
 */
export function apply(repo: string, changes: Change[]): { written: string[]; error?: Error } {
  const temporary: string[] = [];
  const placed: (Change & { file: string; mode?: number })[] = [];
  let error: Error | undefined;
  try {
    const ready = changes.map((change) => {
      if (current(repo, change.path) !== change.before) refuse(change.path, "changed since the patch was shown");
      const file = target(repo, change.path);
      const mode = change.before === null ? undefined : lstatSync(file).mode & 0o7777;
      return { ...change, file, mode };
    }).map((change) => ({ ...change, staged: stage(temporary, change.file, change.after, change.mode) }));
    for (const change of ready) {
      // A link, unlike a rename, does not overwrite a file that has just appeared.
      if (change.before === null) linkSync(change.staged, change.file);
      else renameSync(change.staged, change.file);
      placed.push(change);
    }
  } catch (caught) {
    error = caught as Error;
    for (const { path, before, after, file, mode } of placed.toReversed()) {
      try {
        // Only where the content is still ours.
        if (current(repo, path) !== after) continue;
        if (before === null) rmSync(file);
        else renameSync(stage(temporary, file, before, mode), file);
      } catch {
        // `written` names what stayed.
      }
    }
  } finally {
    for (const file of temporary) rmSync(file, { force: true });
  }
  const written = changes.filter(({ path, after }) => {
    try {
      return current(repo, path) === after;
    } catch {
      return false;
    }
  }).map(({ path }) => path);
  return { written, ...(error && { error }) };
}
