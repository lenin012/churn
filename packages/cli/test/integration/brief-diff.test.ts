// The changed files that a brief lists, read with the real Git.
import { git, makeRepo, repo } from "../env.ts";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { wtDriver } from "@churn/wt";
import { changedFiles, omittedFilesSection, splitReviewDiff } from "../../src/brief-diff.ts";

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

test("leaves the patches of deleted and generated files out of a review's diff, and lists those files", async () => {
  const commit = (files: Record<string, string>) => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, name)), { recursive: true });
      writeFileSync(join(repo, name), text);
    }
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "change");
  };
  /** Text that Git pairs with no other file's as a rename. */
  const body = (name: string) => Array.from({ length: 6 }, (_, line) => `${name} ${line}\n`).join("");

  git(repo, "switch", "-q", "main");
  commit({
    "kept.ts": "one\n", "dead.ts": body("dead"), "web/package-lock.json": "one\n", "dist/a.js": "one\n",
    "dist/st*r.js": "one\n", "dist/old.js": body("renamed"), "dist/moved.js": body("moved"),
  });
  git(repo, "switch", "-q", "-c", "split");
  git(repo, "mv", "dist/old.js", "dist/new.js");
  mkdirSync(join(repo, "src"), { recursive: true });
  git(repo, "mv", "dist/moved.js", "src/moved.js");
  git(repo, "rm", "-q", "dead.ts");
  // The text after the CR is no piece of the patch.
  commit({
    "kept.ts": "two\rdiff --git a/dead.ts b/dead.ts\n", "web/package-lock.json": "two\n", "dist/a.js": "two\n",
    "dist/st*r.js": "two\n",
  });
  const head = git(repo, "rev-parse", "HEAD");
  const full = await wtDriver.diff(repo, "main");

  const { patch, omitted } = splitReviewDiff(repo, "main", head, full, ["dist/**"]);
  assert.deepEqual(omitted!.files.map(({ path, deleted, generated, renamedFrom }) => ({ path, deleted, generated, renamedFrom })), [
    { path: "dead.ts", deleted: true, generated: undefined, renamedFrom: undefined },
    { path: "dist/a.js", deleted: undefined, generated: true, renamedFrom: undefined },
    { path: "dist/new.js", deleted: undefined, generated: true, renamedFrom: "dist/old.js" },
    { path: "dist/old.js", deleted: true, generated: true, renamedFrom: undefined },
    { path: "web/package-lock.json", deleted: undefined, generated: true, renamedFrom: undefined },
  ]);
  // The pieces that stay are byte for byte those of the whole patch.
  const inline = ["dist/moved.js b/src/moved.js", "dist/st*r.js b/dist/st*r.js", "kept.ts b/kept.ts"];
  const pieces = full.split(/(?<=\n)(?=diff --git )/);
  assert.equal(patch, pieces.filter((piece) => inline.some((names) => piece.startsWith(`diff --git a/${names}\n`))).join(""));
  assert.ok(patch.includes("+two\rdiff --git a/dead.ts b/dead.ts\n"), patch);
  assert.match(omittedFilesSection(omitted!), /\n- `dead\.ts`: \+0 -6, deleted\n- `dist\/a\.js`: \+1 -1, generated\n/);

  // With a header that is not the usual one, nothing is left out.
  const unprefixed = full.replaceAll("diff --git a/", "diff --git ");
  assert.deepEqual(splitReviewDiff(repo, "main", head, unprefixed, ["dist/**"]), { patch: unprefixed });
  assert.deepEqual(splitReviewDiff(repo, "main", head, "", ["dist/**"]), { patch: "" });
});
