import assert from "node:assert/strict";
import type { WtDriver } from "@churn/contracts";

export interface WtContractSetup {
  driver: WtDriver;
  repo: string;
  seedBranch(branch: string, from?: string): void | Promise<void>;
  advance(branch: string, edits: Record<string, string | undefined>, subject?: string): string | Promise<string>;
  edit(path: string, file: string, value: string | undefined): void | Promise<void>;
  missing(branch: string): void | Promise<void>;
}

type Case = { name: string; run: (s: WtContractSetup) => Promise<void> };
export const wtDriverCases: Case[] = [
  { name: "Create, adopt, and find a worktree", async run(s) {
    const { driver: d, repo } = s;
    const base = await s.advance("main", { "base.txt": "base\n" });
    const a = await d.ensure(repo, "a", "main"); assert.equal(a.head, base);
    await s.edit(a.path, "edit.txt", "edit\n"); assert.equal((await d.find(repo, "a"))?.dirty, true);
    const made = await d.commit(a.path, "edit");
    assert.equal((await d.ensure(repo, "a", "main")).head, made.head);
    await s.seedBranch("existing", "a"); assert.equal((await d.ensure(repo, "existing", "main")).head, made.head);
    await s.missing("existing"); assert.equal(await d.find(repo, "existing"), undefined);
  } },
  { name: "Commit edits and commit a clean tree", async run(s) {
    const { driver: d, repo } = s;
    await s.advance("main", { ".gitignore": "ignored/\n" });
    const a = await d.ensure(repo, "a", "main");
    await s.edit(a.path, "file.txt", "change\n"); await s.edit(a.path, "ignored/file", "ignored\n");
    const flags: boolean[] = []; const made = await d.commit(a.path, (conflict) => { flags.push(conflict); return "change"; });
    assert.equal(made.committed, true); assert.notEqual(made.head, a.head); assert.deepEqual(flags, [false]);
    assert.deepEqual(await d.commit(a.path, "empty"), { head: made.head, committed: false });
    assert.deepEqual(await d.changedPaths(a.path, "main"), ["file.txt"]);
  } },
  { name: "Rebase an up-to-date branch, a behind branch, and a conflicting branch", async run(s) {
    const { driver: d, repo } = s, a = await d.ensure(repo, "a", "main");
    assert.deepEqual(await d.rebase(a.path, "main"), { status: "unchanged", head: a.head });
    const target = await s.advance("main", { "file.txt": "target\n" });
    assert.deepEqual(await d.rebase(a.path, "main"), { status: "rebased", head: target });
    await s.edit(a.path, "file.txt", "branch\n"); const before = await d.commit(a.path, "branch");
    await s.advance("main", { "file.txt": "other\n" });
    assert.deepEqual(await d.rebase(a.path, "main"), { status: "conflict", files: ["file.txt"] });
    assert.equal((await d.find(repo, "a"))?.head, before.head);
    assert.deepEqual((await d.leaveConflict(a.path, "main")).files, ["file.txt"]);
  } },
  { name: "Leave, inspect, and resolve a conflict", async run(s) {
    const { driver: d, repo } = s;
    await s.advance("main", { "file.txt": "base\n" }); const a = await d.ensure(repo, "a", "main");
    await s.edit(a.path, "file.txt", "branch\n"); await s.edit(a.path, "extra.txt", "extra\n"); await d.commit(a.path, "branch subject");
    const target = await s.advance("main", { "file.txt": "target\n" });
    const conflict = await d.leaveConflict(a.path, "main"); assert.deepEqual(conflict.files, ["file.txt"]);
    assert.deepEqual(conflict.subjects, ["branch subject"]); assert.ok(conflict.notes.some((n) => n.includes("file.txt")));
    assert.deepEqual(await d.unresolved(a.path), conflict); assert.equal(await d.isAncestor(repo, target, (await d.find(repo, "a"))!.head), true);
    await assert.rejects(d.commit(a.path, "resolve"), /marker/);
    await s.edit(a.path, "file.txt", "resolved\n"); const flags: boolean[] = [];
    assert.equal((await d.commit(a.path, (v) => { flags.push(v); return "resolved"; })).committed, true);
    assert.ok(flags.every(Boolean)); assert.ok(flags.length > 0); assert.equal(await d.unresolved(a.path), undefined);
    assert.ok((await d.changedPaths(a.path, "main")).includes("extra.txt"));
    const b = await d.ensure(repo, "b", "main"); await s.edit(b.path, "file.txt", "branch\n"); await d.commit(b.path, "branch");
    const next = await s.advance("main", { "file.txt": "new target\n" }); await d.leaveConflict(b.path, "main");
    await s.edit(b.path, "file.txt", "new target\n"); assert.deepEqual(await d.commit(b.path, "resolve"), { head: next, committed: false });
  } },
  { name: "Fast-forward or refuse the target", async run(s) {
    const { driver: d, repo } = s, a = await d.ensure(repo, "a", "main");
    await s.edit(a.path, "a", "a\n"); const head = (await d.commit(a.path, "a")).head;
    assert.deepEqual(await d.fastForward(a.path, "main"), { status: "merged", targetHead: head });
    const b = await d.ensure(repo, "b", "main"); await s.edit(b.path, "b", "b\n"); await d.commit(b.path, "b");
    const moved = await s.advance("main", { "c": "c\n" }); assert.deepEqual(await d.fastForward(b.path, "main"), { status: "target_moved" });
    assert.equal(await d.resolve(repo, "main"), moved);
    const c = await d.ensure(repo, "c", "main"), main = await d.ensure(repo, "main", "main");
    await s.edit(c.path, "c", "new\n"); await d.commit(c.path, "c"); await s.edit(main.path, "c", "dirty\n");
    assert.equal((await d.fastForward(c.path, "main")).status, "failed"); assert.equal(await d.resolve(repo, "main"), moved);
  } },
  { name: "Remove merged, unmerged, dirty, and absent worktrees", async run(s) {
    const { driver: d, repo } = s, a = await d.ensure(repo, "a", "main");
    assert.deepEqual(await d.remove(repo, "a"), { removed: true, branchKept: false });
    assert.deepEqual(await d.remove(repo, "a"), { removed: false, branchKept: false });
    const b = await d.ensure(repo, "b", "main"); await s.edit(b.path, "b", "b\n"); await assert.rejects(d.remove(repo, "b"));
    assert.equal((await d.find(repo, "b"))?.dirty, true); const head = (await d.commit(b.path, "b")).head;
    assert.deepEqual(await d.remove(repo, "b"), { removed: true, branchKept: true }); assert.equal(await d.resolve(repo, "b"), head);
    assert.deepEqual(await d.remove(repo, "b"), { removed: false, branchKept: true });
    assert.ok(a.path);
  } },
  { name: "Resolve refs, ancestry, and committed changes", async run(s) {
    const { driver: d, repo } = s, a = await d.ensure(repo, "a", "main");
    await s.edit(a.path, "committed.txt", "committed\n"); const head = (await d.commit(a.path, "change")).head;
    await s.edit(a.path, "working.txt", "working\n");
    await s.advance("main", { "target-only.txt": "target-only\n" });
    assert.equal(await d.resolve(repo, "a"), head); assert.equal(await d.resolve(repo, "missing"), undefined);
    assert.equal(await d.isAncestor(a.path, "HEAD", "a"), true); assert.equal(await d.isAncestor(repo, "main", "a"), false); assert.equal(await d.isAncestor(repo, "a", "main"), false);
    assert.deepEqual(await d.changedPaths(a.path, "main"), ["committed.txt"]);
    const diff = await d.diff(a.path, "main"); assert.match(diff, /committed/); assert.doesNotMatch(diff, /working|target-only/);
  } },
  { name: "Rebase preserves tracked edits and replays each commit", async run(s) {
    const { driver: d, repo } = s;
    await s.advance("main", { "file.txt": "base\n" });
    const a = await d.ensure(repo, "a", "main");
    await s.edit(a.path, "file.txt", "branch\n"); await d.commit(a.path, "first");
    await s.edit(a.path, "file.txt", "base\n"); await d.commit(a.path, "second");
    const b = await d.ensure(repo, "b", "a");
    await s.edit(a.path, "file.txt", "working\n");
    await s.advance("main", { "file.txt": "target\n" });
    await assert.rejects(d.rebase(a.path, "main"));
    assert.equal((await d.find(repo, "a"))?.dirty, true);
    await d.commit(a.path, "preserved");
    assert.match(await d.diff(a.path, "main"), /working/);
    assert.deepEqual(await d.rebase(b.path, "main"), { status: "conflict", files: ["file.txt"] });
    const c = await d.ensure(repo, "c", "main"); await s.edit(c.path, "untracked.txt", "untracked\n");
    await s.advance("main", { "other.txt": "other\n" }); await d.rebase(c.path, "main");
    await d.commit(c.path, "preserve untracked"); assert.match(await d.diff(c.path, "main"), /untracked/);
  } },
];
