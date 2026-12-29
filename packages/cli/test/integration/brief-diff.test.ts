// The changed files that a brief lists, read with the real Git.
import { git, makeRepo, repo } from "../env.ts";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { changedFiles } from "../../src/brief-diff.ts";

test("lists renames, deletions, binary files and odd names, from where the branch left its target", () => {
  makeRepo({ "old.ts": "one\ntwo\nthree\n", "gone.ts": "alone\n", "logo.png": "\0a" });
  const from = git(repo, "rev-parse", "HEAD");
  const commit = (files: Record<string, string>) => {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "change");
  };

  git(repo, "switch", "-q", "-c", "work");
  git(repo, "mv", "old.ts", "new.ts");
  git(repo, "rm", "-q", "gone.ts");
  // As a pattern, `a*.ts` would also match `ab.ts`.
  commit({ "logo.png": "\0b", "a*.ts": "star\n", "ab.ts": "plain\n" });
  const to = git(repo, "rev-parse", "HEAD");
  git(repo, "switch", "-q", "main");
  commit({ "only-on-main": "x\n" });
  git(repo, "switch", "-q", "work");

  const changed = changedFiles(repo, "main", to);
  assert.deepEqual([changed.from, changed.to], [from, to]);
  const { diff, ...star } = changed.files.find((file) => file.path === "a*.ts")!;
  assert.deepEqual(star, { path: "a*.ts", added: 1, removed: 0 });
  assert.match(diff!, /\n\+star\n/);
  assert.doesNotMatch(diff!, /plain/);
  assert.deepEqual(changed.files.filter((file) => file.path !== "a*.ts"), [
    { path: "ab.ts", added: 1, removed: 0 },
    { path: "gone.ts", added: 0, removed: 1, deleted: true },
    { path: "logo.png", added: null, removed: null },
    { path: "new.ts", added: 3, removed: 0, renamedFrom: "old.ts" },
    { path: "old.ts", added: 0, removed: 3, deleted: true },
  ]);
});
