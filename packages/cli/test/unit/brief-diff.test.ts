// The changed files that a brief lists, from what Git prints with `-z`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { changedFilesSection, parseChangedFiles } from "../../src/brief-diff.ts";

const from = "a".repeat(40);
const to = "b".repeat(40);
const command = "git --no-pager --literal-pathspecs -c core.fsmonitor=false diff --no-ext-diff --no-textconv --no-color " +
  `--find-renames ${from} ${to} --`;

const records = (...all: string[]) => all.map((record) => `${record}\0`).join("");

test("a rename is a deleted and an added file, and a binary file has no counts", () => {
  const numstat = records("3\t1\tsrc/a.ts", "0\t7\tgone.ts", "0\t4\told.ts", "5\t0\tnew.ts", "-\t-\tlogo.png");
  const names = records("M", "src/a.ts", "D", "gone.ts", "R090", "old.ts", "new.ts", "A", "logo.png");
  assert.deepEqual(parseChangedFiles(numstat, names), [
    { path: "src/a.ts", added: 3, removed: 1 },
    { path: "gone.ts", added: 0, removed: 7, deleted: true },
    { path: "old.ts", added: 0, removed: 4, deleted: true },
    { path: "new.ts", added: 5, removed: 0, renamedFrom: "old.ts" },
    { path: "logo.png", added: null, removed: null },
  ]);
  assert.deepEqual(parseChangedFiles("", ""), []);
});

test("each row gives the path as it must be typed, and the command is spelled once", () => {
  const files = parseChangedFiles(
    records("3\t1\tsrc/a.ts", "1\t0\ta (b)/[c].ts", "0\t7\tgone.ts", "-\t-\tlogo.png", "2\t0\tnew.ts", "0\t2\told.ts"),
    records("D", "gone.ts", "R100", "old.ts", "new.ts"),
  );
  const section = changedFilesSection("change of this work order", "main", { from, to, files });
  assert.match(section, /^## Changed files\n\nThe change of this work order against `main`, /);
  assert.ok(section.includes(`\n${command} <path>\n`), section);
  assert.equal(section.split(command).length, 2, section);
  for (const row of [
    "- `src/a.ts`: +3 -1", "- `'a (b)/[c].ts'`: +1 -0", "- `gone.ts`: +0 -7, deleted", "- `logo.png`: binary",
    '- `new.ts`: +2 -0, renamed from "old.ts"', "- `old.ts`: +0 -2, deleted",
  ]) {
    assert.ok(section.includes(`\n${row}\n`) || section.endsWith(`\n${row}`), `${row}\n${section}`);
  }
});

test("a file that no command can name carries its own diff", () => {
  for (const path of ["a*.ts", "a`b.ts", "a\nb.ts"]) {
    const [file] = parseChangedFiles(records(`1\t0\t${path}`), "");
    assert.equal(file!.path, path);
    const section = changedFilesSection("change", "main", { from, to, files: [{ ...file!, diff: "+added\n" }] });
    assert.ok(section.includes(`- ${JSON.stringify(path)}: +1 -0, no command: its diff is below`), section);
    assert.ok(section.endsWith(`The diff of ${JSON.stringify(path)}:\n\n\`\`\`diff\n+added\n\`\`\``), section);
  }
});
