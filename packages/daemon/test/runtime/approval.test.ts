// The approval rule against real git and wt: a fake cannot say what a change is.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { wtDriver } from "@sf/wt";
import { createContext, createEffects } from "../../src/runtime/index.ts";
import { FakeHc, newItem, tempRoot, world } from "./fakes.ts";

/** An item whose approved commit is on its branch, in a real repository. */
async function approved(t: TestContext) {
  const root = tempRoot(t);
  for (const name of ["WORKTRUNK_CONFIG_PATH", "WORKTRUNK_APPROVALS_PATH", "WORKTRUNK_SYSTEM_CONFIG_PATH"]) {
    process.env[name] = join(root, `${name}.toml`);
  }
  const w = await world(t, { root });
  const git = (dir: string, ...args: string[]) =>
    execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args])
      .toString()
      .trim();
  const save = (dir: string, file: string, text: string, message: string) => {
    writeFileSync(join(dir, file), text);
    git(dir, "add", file);
    git(dir, "commit", "-qm", message);
    return git(dir, "rev-parse", "HEAD");
  };
  git(w.repo, "init", "-q", "-b", "main");
  for (const [key, value] of [["user.name", "t"], ["user.email", "t@t"], ["commit.gpgsign", "false"]]) {
    git(w.repo, "config", key!, value!);
  }
  const base = save(w.repo, "code.py", "if x:\n    a()\nb()\n", "base");
  const worktree = join(root, "item");
  git(w.repo, "worktree", "add", "-q", "-b", "sf/sf-1-thing", worktree, base);
  const head = save(worktree, "work", "done\n", "the work");
  const context = createContext({ env: w.env, hc: new FakeHc(), wt: wtDriver });
  const effects = createEffects(context, () => w.engine);
  const item = { ...(await newItem(w)), worktree, base, head };
  return { w, git, save, worktree, item, effects };
}

test("a commit added after the approved one blocks the merge and is named", async (t) => {
  const { save, worktree, item, effects } = await approved(t);
  save(worktree, "other", "more\n", "slipped in");
  await assert.rejects(effects.rebase(item), /not the one approved[^]*slipped in/);
});

test("a change of indentation alone is another change", async (t) => {
  const { save, worktree, item, effects } = await approved(t);
  save(worktree, "code.py", "if x:\n    a()\n    b()\n", "indent");
  await assert.rejects(effects.rebase(item), /indent/);
});

test("a plain rebase onto a moved target does not block, the second time either", async (t) => {
  const { w, save, item, effects } = await approved(t);
  save(w.repo, "elsewhere", "theirs\n", "upstream");
  const first = await effects.rebase(item);
  assert.equal(first.status, "rebased");
  // As after a crash: the branch has moved and the item still holds the old head.
  const second = await effects.rebase(item);
  assert.deepEqual(second, { ...first, status: "unchanged" });
});
