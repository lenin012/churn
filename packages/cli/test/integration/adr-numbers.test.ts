// The highest ADR number that a branch uses (ADR 0098).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { highestAdrNumber } from "../../src/adr-numbers.ts";

const repo = mkdtempSync(join(tmpdir(), "churn-highest-adr-"));
after(() => rmSync(repo, { recursive: true, force: true }));

const git = (...args: string[]) =>
  execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args]);
const write = (path: string) => writeFileSync(join(repo, path), "x\n");

git("init", "--quiet", "--initial-branch=main");
mkdirSync(join(repo, "notes/decisions"), { recursive: true });
for (const name of ["D0007_a.txt", "D0003_b.txt", "other.txt"]) write(`notes/decisions/${name}`);
write("D0099_outside.txt");
git("add", ".");
git("commit", "--quiet", "-m", "adrs");
write("notes/decisions/D0050_uncommitted.txt");

const numbering = { directory: "notes/decisions", filenamePattern: "^D(\\d+)_.+\\.txt$" };

test("the highest number is that of the committed files in the directory", () => {
  assert.equal(highestAdrNumber(repo, "main", numbering), 7);
  assert.equal(highestAdrNumber(repo, "main", { ...numbering, directory: "notes/none" }), 0);
  // It matches an empty name, which no file has.
  assert.equal(highestAdrNumber(repo, "main", { ...numbering, filenamePattern: "^(\\d*)$" }), 0);
});

test("a matching name without a usable number is refused", () => {
  for (const filenamePattern of ["^(D\\d+)_", "^other(\\d+)?"]) {
    assert.throws(
      () => highestAdrNumber(repo, "main", { ...numbering, filenamePattern }),
      /notes\/decisions\/.*x-churn\.adrNumbering\.filenamePattern/,
    );
  }
});
