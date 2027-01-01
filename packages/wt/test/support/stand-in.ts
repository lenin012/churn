import { join } from "node:path";
import type { Unresolved, WtDriver } from "@churn/contracts";

type Files = Record<string, string>;
type Commit = { parent?: string; files: Files; subject: string; conflict?: Unresolved };
type Tree = { branch: string; path: string; files: Files; present: boolean };

export function createWtStandIn(options: { repo?: string; head?: string; path?: (branch: string) => string } = {}) {
  const repo = options.repo ?? "/repo";
  const initial = options.head ?? "0000000000000000000000000000000000000001";
  const commits = new Map<string, Commit>([[initial, { files: {}, subject: "initial" }]]);
  const branches = new Map<string, string>([["main", initial]]);
  const trees = new Map<string, Tree>();
  const calls: { method: string; args: unknown[] }[] = [];
  let serial = 1;
  const record = (method: string, ...args: unknown[]) => { calls.push({ method, args }); };
  const ref = (name: string) => branches.get(name.replace(/^refs\/heads\//, "")) ?? (commits.has(name) ? name : undefined);
  const requireRef = (name: string) => { const head = ref(name); if (!head) throw new Error(`unknown ref ${name}`); return head; };
  const commitOf = (head: string) => { const value = commits.get(head); if (!value) throw new Error(`unknown commit ${head}`); return value; };
  const make = (parent: string, files: Files, subject: string, conflict?: Unresolved) => {
    let head: string;
    do { head = (++serial).toString(16).padStart(40, "0"); } while (commits.has(head));
    commits.set(head, { parent, files: { ...files }, subject, conflict });
    return head;
  };
  const tree = (path: string) => { const value = [...trees.values()].find((t) => t.path === path && t.present); if (!value) throw new Error(`unknown worktree ${path}`); return value; };
  const headOf = (t: Tree) => requireRef(t.branch);
  const changed = (a: Files, b: Files) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((p) => a[p] !== b[p]).sort();
  const ignored = (t: Tree, p: string) => commitOf(headOf(t)).files[p] === undefined &&
    (t.files[".gitignore"] ?? "").split("\n").some((pattern) => pattern && !pattern.startsWith("#") && (pattern.endsWith("/") ? p.startsWith(pattern) : p === pattern));
  const dirty = (t: Tree) => changed(commitOf(headOf(t)).files, t.files).some((p) => !ignored(t, p));
  const ancestors = (head: string) => { const result: string[] = []; for (let h: string | undefined = head; h; h = commitOf(h).parent) result.push(h); return result; };
  const baseOf = (a: string, b: string) => { const other = new Set(ancestors(b)); const base = ancestors(a).find((h) => other.has(h)); if (!base) throw new Error("no merge base"); return base; };
  const snapshot = (t: Tree) => ({ branch: t.branch, path: t.path, head: headOf(t), dirty: dirty(t) });
  const merge = (ours: string, theirs: string) => {
    const base = commitOf(baseOf(ours, theirs)).files, left = commitOf(ours).files, right = commitOf(theirs).files;
    const files = { ...left }, conflicts: string[] = [];
    for (const p of changed(base, right)) {
      if (left[p] !== base[p] && left[p] !== right[p]) {
        conflicts.push(p);
        files[p] = `<<<<<<< target\n${left[p] ?? ""}=======\n${right[p] ?? ""}>>>>>>> branch\n`;
      } else if (right[p] === undefined) delete files[p]; else files[p] = right[p]!;
    }
    return { files, conflicts };
  };
  const driver: WtDriver = {
    async ensure(_repo, branch, base, settings) {
      record("ensure", _repo, branch, base, settings);
      if (!branches.has(branch)) branches.set(branch, requireRef(base));
      let t = trees.get(branch);
      if (!t || !t.present) { t = { branch, path: options.path?.(branch) ?? join(repo, "..", `repo.${branch}`), files: { ...commitOf(requireRef(branch)).files }, present: true }; trees.set(branch, t); }
      return snapshot(t);
    },
    async find(_repo, branch) { record("find", _repo, branch); const t = trees.get(branch); return t?.present ? snapshot(t) : undefined; },
    async commit(path, message) {
      record("commit", path, message); const t = tree(path), old = headOf(t), previous = commitOf(old), conflict = previous.conflict;
      if (!conflict && !dirty(t)) return { head: old, committed: false };
      const subject = typeof message === "function" ? message(Boolean(conflict)) : message;
      const files = Object.fromEntries(Object.entries(t.files).filter(([p]) => !ignored(t, p)));
      if (conflict) {
        for (const p of conflict.files) if (/^(<{7}|>{7})/m.test(files[p] ?? "")) throw new Error(`conflict markers are left in ${p}`);
        const parent = previous.parent!;
        if (!changed(commitOf(parent).files, files).length) { branches.set(t.branch, parent); t.files = { ...files }; return { head: parent, committed: false }; }
        const head = make(parent, files, subject); branches.set(t.branch, head); return { head, committed: true };
      }
      const head = make(old, files, subject); branches.set(t.branch, head); return { head, committed: true };
    },
    async rebase(path, target) {
      record("rebase", path, target); const t = tree(path), old = headOf(t), onto = requireRef(target);
      if (changed(commitOf(old).files, t.files).some((p) => commitOf(old).files[p] !== undefined)) throw new Error("dirty worktree");
      if (ancestors(old).includes(onto)) return { status: "unchanged", head: old };
      const base = baseOf(old, onto), replay = ancestors(old).filter((h) => h !== base && !ancestors(base).includes(h)).reverse();
      let head = onto;
      for (const original of replay) {
        const commit = commitOf(original), parent = commitOf(commit.parent!), current = commitOf(head), files = { ...current.files }, conflicts: string[] = [];
        for (const p of changed(parent.files, commit.files)) {
          if (current.files[p] !== parent.files[p] && current.files[p] !== commit.files[p]) conflicts.push(p);
          else if (commit.files[p] === undefined) delete files[p]; else files[p] = commit.files[p]!;
        }
        if (conflicts.length) return { status: "conflict", files: conflicts };
        if (changed(current.files, files).length) head = make(head, files, commit.subject);
      }
      const untracked = Object.fromEntries(Object.entries(t.files).filter(([p]) => commitOf(old).files[p] === undefined));
      if (Object.keys(untracked).some((p) => commitOf(head).files[p] !== undefined)) throw new Error("untracked file would be overwritten");
      branches.set(t.branch, head); t.files = { ...commitOf(head).files, ...untracked }; return { status: "rebased", head };
    },
    async leaveConflict(path, target) {
      record("leaveConflict", path, target); const t = tree(path), old = headOf(t), onto = requireRef(target), result = merge(onto, old);
      const stop = new Set(ancestors(onto)); const subjects = ancestors(old).filter((h) => !stop.has(h)).reverse().map((h) => commitOf(h).subject);
      const conflict = { files: result.conflicts, notes: result.conflicts.map((p) => `CONFLICT (content): Merge conflict in ${p}`), subjects };
      const head = make(onto, result.files, "churn: unresolved", conflict); branches.set(t.branch, head); t.files = { ...result.files }; return conflict;
    },
    async unresolved(path) { record("unresolved", path); return commitOf(headOf(tree(path))).conflict; },
    async fastForward(path, target) {
      record("fastForward", path, target); const t = tree(path), old = requireRef(target), head = headOf(t);
      if (!ancestors(head).includes(old)) return { status: "target_moved" };
      const targetTree = trees.get(target); if (targetTree?.present && dirty(targetTree)) return { status: "failed", message: "target worktree is dirty" };
      branches.set(target, head); if (targetTree?.present) targetTree.files = { ...commitOf(head).files }; return { status: "merged", targetHead: head };
    },
    async remove(_repo, branch) {
      record("remove", _repo, branch); const head = branches.get(branch); if (!head) return { removed: false, branchKept: false };
      const t = trees.get(branch); if (t?.present && dirty(t)) throw new Error("dirty worktree");
      const kept = !ancestors(requireRef("main")).includes(head); const removed = Boolean(t?.present) || !kept;
      trees.delete(branch); if (!kept) branches.delete(branch); return { removed, branchKept: kept };
    },
    async resolve(_repo, name) { record("resolve", _repo, name); return name === "HEAD" ? (_repo === repo ? ref("main") : headOf(tree(_repo))) : ref(name); },
    async isAncestor(_repo, ancestor, descendant) { record("isAncestor", _repo, ancestor, descendant); const resolve = (name: string) => name === "HEAD" ? (_repo === repo ? requireRef("main") : headOf(tree(_repo))) : requireRef(name); return ancestors(resolve(descendant)).includes(resolve(ancestor)); },
    async changedPaths(path, base) { record("changedPaths", path, base); const head = headOf(tree(path)); return changed(commitOf(baseOf(requireRef(base), head)).files, commitOf(head).files); },
    async diff(path, base) { record("diff", path, base); const head = headOf(tree(path)), a = commitOf(baseOf(requireRef(base), head)).files, b = commitOf(head).files; return changed(a, b).map((p) => `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n${a[p] === undefined ? "" : `-${a[p]}\n`}${b[p] === undefined ? "" : `+${b[p]}\n`}`).join(""); },
  };
  return {
    driver, repo, calls,
    seedBranch(branch: string, from = "main") { branches.set(branch, requireRef(from)); },
    advance(branch: string, edits: Record<string, string | undefined>, subject = "change") { const old = requireRef(branch), files = { ...commitOf(old).files }; for (const [p, value] of Object.entries(edits)) { if (value === undefined) delete files[p]; else files[p] = value; } const head = make(old, files, subject); branches.set(branch, head); const t = trees.get(branch); if (t?.present) t.files = { ...files }; return head; },
    edit(path: string, file: string, value: string | undefined) { const t = tree(path); if (value === undefined) delete t.files[file]; else t.files[file] = value; },
    missing(branch: string) { const t = trees.get(branch); if (t) t.present = false; },
  };
}
