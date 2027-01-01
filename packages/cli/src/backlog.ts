import { orderGit } from "./order-git.ts";
import { mainCheckoutOf } from "./driver-project.ts";

export const defaultBacklogPath = "docs/plan/BACKLOG.md";
export type BacklogSnapshot = { path: string; commit: string; text: string };
export type BacklogEntry = { ref: string; title: string; markdown: string; line: number };
type Git = (args: string[], options: { maxBuffer: number; env: NodeJS.ProcessEnv; stdio: ["ignore", "pipe", "pipe"] }) => Buffer;

export function validateBacklogPath(path: string): void {
  if (!path || /^[A-Za-z]:/.test(path) || /[\\\x00-\x1f\x7f:~^?*\[\]]/.test(path) ||
    path.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error(`invalid backlog path: ${JSON.stringify(path)}; use a literal repository-relative path`);
  }
}

export function readBacklogSnapshot(dir: string, path = defaultBacklogPath, git: Git = orderGit,
  checkout: (dir: string) => string = mainCheckoutOf): BacklogSnapshot {
  validateBacklogPath(path);
  const repo = checkout(dir);
  const options = { maxBuffer: Infinity, env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" },
    stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"] };
  const run = (...args: string[]) => git(["-C", repo, ...args], options);
  let commit: string;
  try { commit = run("rev-parse", "--verify", "--end-of-options", "HEAD^{commit}").toString("utf8").trim(); }
  catch { throw new Error(`cannot resolve committed HEAD for ${path}`); }
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) throw new Error(`invalid committed HEAD for ${path}`);
  let tree: string;
  try { tree = run("--literal-pathspecs", "ls-tree", "-z", commit, "--", path).toString("utf8"); }
  catch { throw new Error(`cannot read committed tree for ${path}`); }
  const match = /^(\d{6}) (\w+) ([0-9a-f]+)\t([^\0]+)\0$/.exec(tree);
  if (!match || match[4] !== path) throw new Error(`committed backlog path ${path} is missing or unreadable`);
  if (match[1] !== "100644" && match[1] !== "100755") {
    const kind = match[1] === "120000" ? "symlink" : match[1] === "160000" ? "submodule" : match[2] === "tree" ? "directory" : "non-regular file";
    throw new Error(`committed backlog path ${path} is a ${kind}`);
  }
  if (match[2] !== "blob") throw new Error(`committed backlog path ${path} is not a regular blob`);
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(run("cat-file", "blob", match[3]!)); }
  catch { throw new Error(`cannot read committed blob for ${path} at ${commit}`); }
  return { path, commit, text };
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export function parseBacklog(snapshot: BacklogSnapshot): BacklogEntry[] {
  const lines = snapshot.text.match(/[^\r\n]*(?:\r\n|\n|\r|$)/g)?.filter(Boolean) ?? [];
  const entries: BacklogEntry[] = [];
  const seen = new Map<string, number>();
  let section: string | undefined;
  let fence: { marker: string; length: number } | undefined;
  let current: { title: string; ref: string; line: number; start: number } | undefined;
  const content = (line: string) => line.replace(/(?:\r\n|\n|\r)$/, "");
  const finish = (end: number) => {
    if (!current) return;
    while (end > current.start && !content(lines[end - 1]!).trim()) end--;
    const markdown = lines.slice(current.start, end).join("").replace(/(?:\r\n|\n|\r)$/, "");
    entries.push({ ref: current.ref, title: current.title, markdown, line: current.line });
    current = undefined;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = content(lines[i]!);
    if (fence) {
      const close = /^(`+|~+)\s*$/.exec(line);
      if (close && close[1]![0] === fence.marker && close[1]!.length >= fence.length) fence = undefined;
      continue;
    }
    const opening = /^(`{3,})[^`]*$|^(~{3,})/.exec(line);
    if (opening) {
      finish(i);
      const markers = opening[1] ?? opening[2]!;
      fence = { marker: markers[0]!, length: markers.length };
      continue;
    }
    if (current && line.trim() && !/^\s/.test(line)) finish(i);
    const heading = /^##(?:\s+(.*?)\s*#*\s*)?$/.exec(line);
    if (heading) { finish(i); section = heading[1] ?? ""; continue; }
    if (/^###(?:\s|$)/.test(line)) { finish(i); continue; }
    if (section === undefined || !/^\d+[.)](?:\s|$)/.test(line)) continue;
    finish(i);
    const entry = /^\d+\.\s+\*\*(.+?)\*\*(?:\s|:|$)/.exec(line);
    if (!entry) throw new Error(`${snapshot.path}:${i + 1}: malformed backlog entry`);
    const sectionSlug = slug(section);
    const titleSlug = slug(entry[1]!);
    if (!sectionSlug || !titleSlug) throw new Error(`${snapshot.path}:${i + 1}: empty backlog reference component`);
    const ref = `${sectionSlug}:${titleSlug}`;
    const previous = seen.get(ref);
    if (previous !== undefined) throw new Error(`${snapshot.path}:${previous} and ${snapshot.path}:${i + 1}: duplicate backlog reference ${ref}`);
    seen.set(ref, i + 1);
    current = { ref, title: entry[1]!, line: i + 1, start: i };
  }
  finish(lines.length);
  return entries;
}

export function findBacklogEntry(snapshot: BacklogSnapshot, ref: string): BacklogEntry {
  const entry = parseBacklog(snapshot).find((candidate) => candidate.ref === ref);
  if (!entry) throw new Error(`unknown backlog reference ${ref}; run churn curate backlog list`);
  return entry;
}
