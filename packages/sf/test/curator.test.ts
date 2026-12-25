import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { glob, reader } from "../src/reader.ts";

const temp = mkdtempSync(join(tmpdir(), "sf-curator-"));
after(() => rmSync(temp, { recursive: true }));
const repo = join(temp, "repo");
const outside = join(temp, "outside");

const write = (path: string, text = `${path}\n`) => {
  mkdirSync(dirname(join(temp, path)), { recursive: true });
  writeFileSync(join(temp, path), text);
};
const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args]);

write("outside/secret.txt");
write("outside/moved/a.txt");
write("repo/.gitignore", ".env\nbuild/\n");
write("repo/src/a.ts");
write("repo/moved/a.txt");
write("repo/certs/server.pem");
write("repo/deep/er/.env.local");
write("repo/private/note.txt");
git("init", "-q");
git("add", ".");
write("repo/new.ts");
write("repo/.env");
write("repo/build/out.js");
rmSync(join(repo, "moved"), { recursive: true });
symlinkSync(join(outside, "moved"), join(repo, "moved"));
symlinkSync(join(outside, "secret.txt"), join(repo, "out-link"));
symlinkSync("certs/server.pem", join(repo, "pem-link"));
symlinkSync("src/a.ts", join(repo, "good-link"));

const deny = ["Read(.env*)", "Read(**/*.pem)", "Read(private/**)", "Bash(rm *)"];
const read = reader(repo, deny);

test("tracked and untracked files are listed and readable, and nothing else is", () => {
  assert.deepEqual(read.files(), [".gitignore", "new.ts", "src/a.ts"]);
  assert.equal(read.resolve("src/a.ts"), "src/a.ts");
  assert.equal(read.resolve("new.ts"), "new.ts");
  assert.equal(read.contents("src/a.ts"), "repo/src/a.ts\n");
});

test("folders that hold a readable file resolve", () => {
  assert.equal(read.resolve("."), "");
  assert.equal(read.resolve("src/"), "src");
});

test("an absolute path inside the repository works", () => {
  assert.equal(read.resolve(join(repo, "src/a.ts")), "src/a.ts");
  assert.equal(read.resolve(join(realpathSync(repo), "src/a.ts")), "src/a.ts");
});

test("a link to a readable file gives the real path", () => {
  assert.equal(read.resolve("good-link"), "src/a.ts");
});

const refused: [string, RegExp][] = [
  [".env", /denied by the rule Read\(\.env\*\)/],
  [".ENV", /denied by the rule Read\(\.env\*\)/],
  ["certs/server.pem", /denied by the rule Read\(\*\*\/\*\.pem\)/],
  ["deep/er/.env.local", /denied by the rule Read\(\.env\*\)/],
  ["private", /denied by the rule Read\(private\/\*\*\)/],
  [".git/config", /ignored by git/],
  ["build/out.js", /ignored by git/],
  ["build", /holds no file/],
  ["certs", /holds no file/],
  ["missing.ts", /does not exist/],
  ["../x", /outside the repository/],
  [join(outside, "secret.txt"), /outside the repository/],
  ["out-link", /link to a path outside/],
  ["pem-link", /denied by the rule Read\(\*\*\/\*\.pem\)/],
  ["moved", /link to a path outside/],
  ["moved/a.txt", /link to a path outside/],
];

for (const [path, reason] of refused) {
  test(`${path} is refused`, () => {
    assert.throws(() => read.resolve(path), reason);
  });
}

test("git still keeps ignored files out when no rule denies them", () => {
  const open = reader(repo, []);
  assert.throws(() => open.resolve(".env"), /ignored by git/);
  assert.ok(!open.files().includes(".env"));
});

test("a bare Read denies everything", () => {
  const closed = reader(repo, ["Read"]);
  assert.deepEqual(closed.files(), []);
  assert.throws(() => closed.resolve("src/a.ts"), /denied by the rule Read$/);
});

const patterns: [string, string[], string[]][] = [
  ["//etc/hosts", ["/etc/hosts"], ["/r/etc/hosts"]],
  ["~/keys", [join(homedir(), "keys/id")], ["/r/keys"]],
  ["/top", ["/r/top", "/r/top/in"], ["/r/a/top"]],
  ["a/b", ["/r/a/b"], ["/r/x/a/b"]],
  ["./a/b", ["/r/a/b"], ["/r/x/a/b"]],
  ["./name", ["/r/name", "/r/x/name"], ["/r/names"]],
  ["name", ["/r/name", "/r/x/name/in", "/r/NAME"], ["/r/myname"]],
  ["dir/", ["/r/dir/in", "/r/x/dir/in"], ["/r/dir"]],
  ["a/*.ts", ["/r/a/x.ts", "/r/a/.x.ts"], ["/r/a/b/x.ts"]],
  ["a?c", ["/r/abc"], ["/r/a/c", "/r/ac"]],
  ["a/**/z", ["/r/a/z", "/r/a/b/c/z"], ["/r/z"]],
  ["**/*secret*", ["/r/secret", "/r/a/my-secrets.txt"], ["/other/secret"]],
  ["a+(b).c", ["/r/a+(b).c"], ["/r/aab.c"]],
];

test("each pattern form", () => {
  for (const [pattern, hits, misses] of patterns) {
    for (const path of hits) assert.match(path, glob(pattern, "/r"), pattern);
    for (const path of misses) assert.doesNotMatch(path, glob(pattern, "/r"), pattern);
  }
  assert.match("/r.1/x", glob("x", "/r.1"));
  assert.doesNotMatch("/r01/x", glob("x", "/r.1"));
});

test("a pattern that cannot be applied throws and is named", () => {
  for (const pattern of ["!a", "a\\b", "[ab]", "a]", "{a,b}", "a}"]) {
    assert.throws(() => reader(repo, [`Read(${pattern})`]), (error: Error) => error.message.includes(pattern));
  }
  assert.throws(() => reader(repo, ["Read(.env"]), /Read\(\.env/);
});
