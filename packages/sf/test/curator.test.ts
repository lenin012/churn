import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import curator, { type CuratorContext } from "../src/curator.ts";
import type { FeatureDraft, OrderDraft } from "../src/draft.ts";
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

// The curator's tools, on the extension itself, with no pi and no model.
const app = join(temp, "app");
write("app/.gitignore", "ignored.txt\n");
write("app/src/a.ts", "export const answer = 42;\n// ERR_KNOWN\n");
write("app/denied.key", "token = hunter2\n");
write("app/ignored.txt", "token ERR_HIDDEN\n");
execFileSync("git", ["-C", app, "init", "-q"]);

let runs = 0;

/** The tools of one run, and what it wrote. */
function run() {
  const context: CuratorContext = {
    repo: app, result: join(temp, `result-${++runs}.json`), deny: ["Read(*.key)"],
    mustAsk: [], publicNames: ["ERR_[A-Z]+"], answers: "",
  };
  process.env.SF_CURATOR = JSON.stringify(context);
  const tools: Record<string, (args: object) => Promise<string>> = {};
  curator({
    registerTool: ({ name, execute }) => (tools[name] = async (args) => (await execute("c", args)).content[0]!.text),
  });
  const written = () => (existsSync(context.result) ? JSON.parse(readFileSync(context.result, "utf8")) : undefined);
  return { call: (name: string, args: object = {}) => tools[name]!(args), written };
}

const order: OrderDraft = {
  title: "Change the answer",
  kind: "fix",
  need: "The answer is wrong.",
  evidence: [{ claim: "The answer is 42.", file: "src/a.ts", quote: "export const answer = 42;" }],
  outcome: [{ id: "o1", text: "The answer is 43." }],
  acceptance: [{ outcome: "o1", check: "inspect", where: "src/a.ts", shows: "43" }],
  scope: { change: ["src/a.ts"], add: ["new.ts"], leave: [] },
  decisions: { follows: [], needs_adr: null },
  assumptions: [],
  decided: [],
};

const slice = (id: string): FeatureDraft["slices"][number] => ({
  id, title: id, kind: "feat", change: "Change it.", outcome: "It is changed.",
  proof: { check: "inspect", where: `${id}.ts`, shows: "the change" }, touches: [], adds: [`${id}.ts`], after: [],
});
const { title, need, evidence, decisions, assumptions, decided } = order;
const feature: FeatureDraft = {
  title, need, evidence, decisions, assumptions, decided, slices: [slice("s1"), slice("s2")],
};
const question = { field: "outcome.o1", question: "Which?", options: ["43", "44"], default: "43", blocks: true };

test("the reading tools give nothing of an ignored or a denied file", async () => {
  const { call } = run();
  for (const path of ["denied.key", "ignored.txt"]) await assert.rejects(call("read", { path }), /denied|ignored/);
  assert.equal(await call("grep", { pattern: "token|hunter2|HIDDEN" }), "no matches");
  assert.equal(await call("find", { pattern: "*" }), ".gitignore\nsrc/a.ts");
  assert.equal(await call("ls"), ".gitignore\nsrc/");
});

test("the reading tools narrow their output and say what they cut", async () => {
  write("app/many/hits.txt", `${"h".repeat(400)}\n`.repeat(2001));
  const { call } = run();
  assert.equal(await call("read", { path: "src/a.ts", offset: 2 }), "// ERR_KNOWN\n(shown: lines 2-2 of 2)");
  assert.match(await call("read", { path: "many/hits.txt" }), /\(shown: lines 1-124 of 2001\)$/);
  const found = await call("grep", { pattern: "^H", path: "many", glob: "*.txt", ignoreCase: true });
  assert.ok(found.startsWith(`many/hits.txt:1: ${"h".repeat(300)}\n`));
  assert.ok(found.endsWith("\n(1901 more matches left out)"));
  assert.equal(await call("ls", { path: "many" }), "hits.txt");
  rmSync(join(app, "many"), { recursive: true });
});

test("a refused draft writes no result", async () => {
  const { call, written } = run();
  const quoted = [{ claim: "c", file: "denied.key", quote: "token = hunter2" }];
  await assert.rejects(call("propose_order", { ...order, evidence: quoted }), /refused:\n- denied\.key is denied/);
  await assert.rejects(call("propose_order", { ...order, title: "Add ERR_HIDDEN" }), /"ERR_HIDDEN" is a new public/);
  await assert.rejects(call("propose_feature", { ...feature, slices: [slice("s1"), slice("s1")] }), /used twice/);
  await assert.rejects(call("ask_owner", { questions: [{ ...question, default: "45" }] }), /The default "45"/);
  assert.equal(written(), undefined);
});

test("a hidden path is refused the same way whether or not it exists", async () => {
  const { call } = run();
  symlinkSync(outside, join(app, "link"));
  for (const path of ["denied.key", "no.key", "ignored.txt", "link", "link/secret.txt", "link/no.txt"]) {
    const reason = /refused:\n- \S+ (is denied|is ignored|is a link|cannot be checked)/;
    await assert.rejects(call("propose_order", { ...order, scope: { change: [], add: [path], leave: [] } }), reason);
    await assert.rejects(call("propose_feature", { ...feature, slices: [{ ...slice("s1"), touches: [path] }] }), reason);
  }
});

test("a good order, feature and questions are written, one per run", async () => {
  const good: [string, object, object][] = [
    ["propose_order", order, { kind: "order", order }],
    ["propose_feature", feature, { kind: "feature", feature }],
    ["ask_owner", { questions: [question] }, { kind: "questions", questions: [question] }],
  ];
  for (const [name, args, result] of good) {
    const { call, written } = run();
    await call(name, args);
    await assert.rejects(call(name, args), /already has its result/);
    assert.deepEqual(written(), result);
  }
});
