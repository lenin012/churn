// A direct edit (ADR 0077): the exact text of a few files of the checkout, shown as a patch and written as shown.
// Node built-ins only and no UI, so that nothing but the owner's choice stands between `preview` and `apply`.
import { randomUUID } from "node:crypto";
import {
  chmodSync, linkSync, lstatSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { Context, Pi } from "./attach.ts";
import { type Binding, fingerprint } from "./binding.ts";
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
    // Some file systems take these for one file.
    const fold = path.normalize("NFC").toLowerCase();
    const other = folded.get(fold);
    if (other !== undefined && other !== path) {
      refuse(path, `differs from ${JSON.stringify(other)} only by letter case or Unicode form`);
    }
    folded.set(fold, path);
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

/** What the assistant proposes. It is inert: it holds no approval, and it is kept in memory only. */
export interface Proposal {
  summary: string;
  edits: Edit[];
  session: string | undefined;
}

export interface Preview {
  proposal: Proposal;
  changes: Change[];
  patch: string;
}

const EDIT = {
  type: "object",
  properties: { path: { type: "string" }, old: { type: "string" }, new: { type: "string" } },
  required: ["path", "old", "new"],
  additionalProperties: false,
};

/** The one direct edit that may be pending, and `propose_edit`, which records it. Only the owner's `apply` writes. */
export function directEdit(pi: Pi, binding: Binding) {
  let pending: Proposal | undefined;
  let applying = false;

  /** Why this console may not write, or nothing. */
  const blocked = (): string | undefined => {
    if (!binding.side) return "no side is declared, so this console writes nothing";
    if (fingerprint(binding) !== binding.fingerprint) {
      return "Churn changed since this console started: quit and run `churn console` again";
    }
    try {
      if (realpathSync(binding.repo) === binding.repo) return undefined;
    } catch {
      // Said below.
    }
    return "the checkout is not where it was when this console started";
  };

  pi.registerTool({
    name: "propose_edit",
    label: "Propose a direct edit",
    description: "Proposes one small change of files of this checkout. It changes nothing: only the owner applies it. " +
      "Each `old` must occur exactly once; an empty `old` creates a new file. It replaces an earlier proposal.",
    parameters: {
      type: "object",
      properties: { summary: { type: "string" }, edits: { type: "array", minItems: 1, items: EDIT } },
      required: ["summary", "edits"],
      additionalProperties: false,
    },
    async execute(_toolCallId, { summary, edits }: { summary: string; edits: Edit[] }, _signal, _onUpdate, ctx) {
      const why = blocked();
      if (why !== undefined) throw new Error(why);
      // So that the model learns of a mismatch.
      const paths = plan(binding.repo, edits).map(({ path }) => path).join(", ");
      pending = { summary, edits, session: ctx?.sessionManager.getSessionId() };
      ctx?.ui.notify(`churn: direct edit of ${paths} proposed, not applied: /churn → Review direct edit`, "info");
      const text = "Nothing was changed. The owner may review this under /churn → Review direct edit, and apply it or not.";
      return { content: [{ type: "text", text }], details: undefined };
    },
  });

  return {
    status: (): "read-only" | "proposed" | "applying" => (applying ? "applying" : pending ? "proposed" : "read-only"),
    proposal: () => pending,
    clear(): void {
      pending = undefined;
    },

    /** The patch of the pending proposal, against the files as they are now. */
    async preview(): Promise<Preview> {
      const proposal = pending;
      if (!proposal) throw new Error("no direct edit is proposed");
      const exec: Exec["exec"] = (command, args, options) => pi.exec(command, args, options);
      // The console's folder holds its sessions.
      return { proposal, ...await preview(exec, dirname(binding.sessions), binding.repo, proposal.edits) };
    },

    /** Writes what `shown` showed, once, if it is still what is proposed. `draw` shows that it is being applied. */
    async apply(shown: Preview, ctx: Context, draw: () => void): Promise<{ written: string[]; error?: Error }> {
      applying = true;
      try {
        draw();
        await new Promise((resolve) => setImmediate(resolve));
        // No `await` from here on.
        if (shown.proposal !== pending) throw new Error("the proposal was replaced or dropped since it was shown");
        if (ctx.sessionManager.getSessionId() !== pending.session) throw new Error("the session changed since the proposal");
        const why = blocked();
        if (why !== undefined) throw new Error(why);
        pending = undefined;
        return apply(binding.repo, shown.changes);
      } finally {
        applying = false;
      }
    },
  };
}
