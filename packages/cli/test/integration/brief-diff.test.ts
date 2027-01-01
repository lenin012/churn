// The changed files that a brief lists, read with the real Git.
import { git, makeRepo, repo } from "../env.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { wtDriver } from "@churn/wt";
import {
  changedFiles, codeChangeSections, gitChangeSource, omittedFilesSection, PATCH_LIMIT, splitReviewDiff,
} from "../../src/brief-diff.ts";
import { briefFiles } from "../../src/brief-files.ts";
import { fixDiff } from "../../src/review.ts";
import { referencesOf } from "../brief-layout.ts";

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

test("above the limit, each row's lines cut that file's patch out of the patch file", async () => {
  const commit = (files: Record<string, string>) => {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "change");
  };
  git(repo, "switch", "-q", "main");
  commit({ "moved-from.txt": "a\nb\nc\nd\n", "edited.txt": "one\n" });
  const base = git(repo, "rev-parse", "HEAD");
  git(repo, "switch", "-q", "-c", "big");
  commit({ "edited.txt": "two\n", "large.txt": "line\n".repeat(PATCH_LIMIT / 4) });
  const read = git(repo, "rev-parse", "HEAD");
  git(repo, "mv", "moved-from.txt", "moved-to.txt");
  commit({ "edited.txt": "three", "bytes.bin": "\0x" });
  const head = git(repo, "rev-parse", "HEAD");
  git(repo, "switch", "-q", "main");
  commit({ "target-only": "x\n" });
  git(repo, "switch", "-q", "big");

  const files = briefFiles(mkdtempSync(join(tmpdir(), "brief-diff-")));
  const patch = await wtDriver.diff(repo, "main");
  const fix = { from: read, to: head, patch: fixDiff(repo, read, head) };
  const made = codeChangeSections(
    { what: "change", target: "main", patch, fix },
    gitChangeSource(repo, "main", head, read),
    files,
  );
  await files.write();
  writeFileSync(join(files.paths()[0]!, "..", "..", "brief.md"), "");

  for (const [text, from, rows] of [
    [made.change.changedFiles!, base, [
      ["bytes.bin", "binary", ["bytes.bin"]],
      ["edited.txt", "+1 -1", ["edited.txt"]],
      ["large.txt", `+${PATCH_LIMIT / 4} -0`, ["large.txt"]],
      ["moved-from.txt", "+0 -4, deleted", ["moved-from.txt", "moved-to.txt"]],
      ["moved-to.txt", '+4 -0, renamed from "moved-from.txt"', ["moved-from.txt", "moved-to.txt"]],
    ]],
    [made.fix!, read, [
      ["bytes.bin", "binary", ["bytes.bin"]],
      ["edited.txt", "+1 -1", ["edited.txt"]],
      ["moved-from.txt", "+0 -4, deleted", ["moved-from.txt", "moved-to.txt"]],
      ["moved-to.txt", '+4 -0, renamed from "moved-from.txt"', ["moved-from.txt", "moved-to.txt"]],
    ]],
  ] as const) {
    assert.doesNotMatch(text, /target-only/);
    assert.equal(text.match(/^- /gm)!.length, rows.length, text);
    const [reference] = referencesOf(text);
    const lines = reference!.content.toString().split(/(?<=\n)/);
    for (const [path, notes, paths] of rows) {
      const row = text.split("\n").find((line) => line.startsWith(`- \`${path}\`: ${notes}, lines `));
      const [, first, last] = /lines (\d+)-(\d+)$/.exec(row ?? "") ?? assert.fail(`${path}\n${text}`);
      const own = execFileSync(
        "git",
        ["-C", repo, "diff", "--no-color", "--find-renames", from, head, "--", ...paths],
        { encoding: "utf8" },
      );
      assert.equal(lines.slice(Number(first) - 1, Number(last)).join(""), own, path);
    }
  }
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
