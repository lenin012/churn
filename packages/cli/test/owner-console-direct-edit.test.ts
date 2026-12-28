// A direct edit on a throwaway checkout.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import fs, {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Exec } from "../assets/owner-console/client.ts";
import { apply, type Edit, plan, preview } from "../assets/owner-console/direct-edit.ts";

const exec: Exec["exec"] = (command, args, { cwd, timeout }) =>
  new Promise((resolve) => {
    execFile(command, args, { cwd, timeout }, (error, stdout, stderr) => {
      resolve({ stdout, stderr, code: error ? Number(error.code) : 0, killed: error?.killed ?? false });
    });
  });

function checkout(t: test.TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-edit-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const folder = join(root, "console");
  mkdirSync(join(repo, "src"), { recursive: true });
  mkdirSync(folder);
  execFileSync("git", ["init", "-q", repo]);
  writeFileSync(join(repo, "a.txt"), "one\ntwo\nthree\n");
  writeFileSync(join(repo, "src", "b.sh"), "echo b\n");
  chmodSync(join(repo, "src", "b.sh"), 0o755);
  const read = (path: string) => readFileSync(join(repo, path), "utf8");
  /** Every name in the checkout but Git's own, so that a temporary file shows. */
  const names = () =>
    readdirSync(repo, { recursive: true, encoding: "utf8" }).filter((name) => !name.startsWith(".git")).sort();
  return { repo, folder, read, names };
}

const both: Edit[] = [
  { path: "a.txt", old: "two", new: "2" },
  { path: "src/b.sh", old: "echo b", new: "echo $& b" },
];

test("files are written exactly as previewed, with their mode, and a new one is created", async (t) => {
  const { repo, folder, read, names } = checkout(t);
  const { changes, patch } = await preview(exec, folder, repo, [
    ...both,
    { path: "a.txt", old: "2\n", new: "2\n2b\n" },
    { path: "src/new.txt", old: "", new: "new\n" },
    { path: "src/new.txt", old: "new", new: "newer" },
  ]);
  assert.match(patch, /^--- a\/a\.txt\n\+\+\+ b\/a\.txt\n@@ /);
  assert.ok(patch.includes("--- /dev/null\n+++ b/src/new.txt\n"), patch);
  assert.equal(read("a.txt"), "one\ntwo\nthree\n");
  assert.deepEqual(readdirSync(folder), []);

  assert.deepEqual(apply(repo, changes), { written: ["a.txt", "src/b.sh", "src/new.txt"] });
  assert.equal(read("a.txt"), "one\n2\n2b\nthree\n");
  assert.equal(read("src/b.sh"), "echo $& b\n");
  assert.equal(read("src/new.txt"), "newer\n");
  assert.equal(statSync(join(repo, "src", "b.sh")).mode & 0o777, 0o755);
  assert.deepEqual(names(), ["a.txt", "src", "src/b.sh", "src/new.txt"]);
});

test("a refused edit writes nothing", (t) => {
  const { repo, read, names } = checkout(t);
  writeFileSync(join(repo, "latin1.txt"), Buffer.from([0x61, 0xff]));
  writeFileSync(join(repo, "nul.txt"), "a\0b");
  writeFileSync(join(repo, "twice.txt"), "aaa");
  symlinkSync(join(repo, "a.txt"), join(repo, "link.txt"));
  symlinkSync(join(repo, "src"), join(repo, "linked"));
  const before = names();
  const create = (path: string): Edit => ({ path, old: "", new: "x" });
  const cases: [edits: Edit[], diagnostic: RegExp][] = [
    [[], /no edit/],
    ...["", "/tmp/x", "./x", "src//x", "src/", "../x", "src/../x", "src\\x", "x\u202e", "x\n"].map(
      (path): [Edit[], RegExp] => [[create(path)], /not a plain path/],
    ),
    [[create(".git/x")], /inside \.git/],
    [[create("src/.GIT")], /inside \.git/],
    [[create("missing/x")], /parent/],
    [[create("linked/x")], /parent/],
    [[create("a.txt/x")], /parent/],
    [[{ path: "link.txt", old: "one", new: "1" }], /not a regular file/],
    [[create("src")], /not a regular file/],
    [[create("x"), create("X")], /letter case/],
    [[{ path: "latin1.txt", old: "a", new: "b" }], /UTF-8/],
    [[{ path: "nul.txt", old: "a", new: "c" }], /UTF-8/],
    [[{ path: "a.txt", old: "one", new: "\0" }], /UTF-8/],
    [[{ path: "a.txt", old: "one", new: "\ud800" }], /UTF-8/],
    [[create("a.txt")], /exists already/],
    [[{ path: "none.txt", old: "a", new: "b" }], /does not exist/],
    [[{ path: "a.txt", old: "four", new: "4" }], /exactly once/],
    [[{ path: "a.txt", old: "o", new: "0" }], /exactly once/],
    [[{ path: "twice.txt", old: "aa", new: "b" }], /exactly once/],
    [[{ path: "x", old: "", new: "" }], /changes nothing/],
    [[{ path: "a.txt", old: "one", new: "one" }], /changes nothing/],
    [[{ path: "a.txt", old: "one", new: "1" }, { path: "a.txt", old: "1", new: "one" }], /would not change/],
  ];
  for (const [edits, diagnostic] of cases) {
    // A good edit beside the bad one is not written either.
    const all = edits.length ? [both[1]!, ...edits] : edits;
    assert.throws(() => plan(repo, all), diagnostic, JSON.stringify(edits));
  }
  assert.deepEqual(names(), before);
  assert.equal(read("a.txt"), "one\ntwo\nthree\n");
  assert.equal(read("src/b.sh"), "echo b\n");
});

test("a stale second file leaves the first untouched", (t) => {
  const { repo, read, names } = checkout(t);
  const changes = plan(repo, both);
  writeFileSync(join(repo, "src", "b.sh"), "echo other\n");
  const { written, error } = apply(repo, changes);
  assert.deepEqual(written, []);
  assert.match(error!.message, /changed since/);
  assert.equal(read("a.txt"), "one\ntwo\nthree\n");
  assert.equal(read("src/b.sh"), "echo other\n");
  assert.deepEqual(names(), ["a.txt", "src", "src/b.sh"]);
});

test("a write that fails halfway is rolled back", (t) => {
  const { repo, read, names } = checkout(t);
  const changes = plan(repo, [{ path: "new.txt", old: "", new: "x" }, ...both]);
  const rename = fs.renameSync;
  let calls = 0;
  t.mock.method(fs, "renameSync", (from: string, to: string) => {
    if (++calls === 2) throw new Error("disk full");
    rename(from, to);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const { written, error } = apply(repo, changes);
  assert.deepEqual(written, []);
  assert.equal(error!.message, "disk full");
  assert.ok(!existsSync(join(repo, "new.txt")));
  assert.equal(read("a.txt"), "one\ntwo\nthree\n");
  assert.equal(read("src/b.sh"), "echo b\n");
  assert.deepEqual(names(), ["a.txt", "src", "src/b.sh"]);
});

test("the preview shows what a terminal would hide", async (t) => {
  const { repo, folder } = checkout(t);
  const { patch } = await preview(exec, folder, repo, [{ path: "a.txt", old: "two", new: "\ttw\u202eo\r" }]);
  assert.ok(patch.includes("+⇥ tw<U+202E>o<U+000D>\n"), patch);
  assert.deepEqual(readdirSync(folder), []);
});
