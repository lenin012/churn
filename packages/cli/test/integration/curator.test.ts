import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { CuratorRules, Role } from "@churn/contracts";
import { statePaths } from "@churn/journal";
import { runCurator } from "../../src/curator-pi.ts";
import curator, { type CuratorContext } from "../../src/curator.ts";
import { feedbackNotesOf, openDb } from "../../src/db.ts";
import type { FeatureDraft, OrderDraft } from "../../src/draft.ts";
import { glob, reader } from "../../src/reader.ts";

const temp = mkdtempSync(join(tmpdir(), "churn-curator-"));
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
function run(more: Partial<CuratorContext> = {}) {
  const context: CuratorContext = {
    state: join(temp, "feedback"), project: app, requestId: "r1", run: `run-${runs + 1}`, runPid: process.pid,
    repo: app, result: join(temp, `result-${++runs}.json`), deny: ["Read(*.key)"],
    mustAsk: [], publicNames: ["ERR_[A-Z]+"], answers: "", ...more,
  };
  process.env.CHURN_CURATOR = JSON.stringify(context);
  const tools: Record<string, (args: object) => Promise<string>> = {};
  let filter: Parameters<Parameters<typeof curator>[0]["on"]>[1];
  curator({
    registerTool: ({ name, execute }) => (tools[name] = async (args) => (await execute("c", args)).content[0]!.text),
    on: (_event, handler) => void (filter = handler),
  });
  const written = () => (existsSync(context.result) ? JSON.parse(readFileSync(context.result, "utf8")) : undefined);
  return { call: (name: string, args: object = {}) => tools[name]!(args), written, filter: filter! };
}

/** The curator's stored notes, as this file's direct runs leave them. */
function notes() {
  const db = openDb(statePaths({ CHURN_STATE_DIR: join(temp, "feedback") }).db);
  try {
    return feedbackNotesOf(db, app);
  } finally {
    db.close();
  }
}

test("feedback replaces this run's note and ends nothing", async () => {
  const { call, written } = run({ run: "replaced" });
  assert.equal(await call("feedback", { text: "WISH: first-note" }), "feedback recorded");
  assert.equal(await call("feedback", { text: "WISH: second-note" }), "feedback recorded");
  assert.equal(written(), undefined);
  assert.deepEqual(
    notes().filter(({ runId }) => runId === "replaced").map(({ role, requestId, note }) => [role, requestId, note]),
    [["curator", "r1", "WISH: second-note"]],
  );

  await call("propose_order", order);
  assert.deepEqual(written(), { kind: "order", order });
});

test("feedback of an ended run writes nothing", async () => {
  const ended = spawnSync(process.execPath, ["-e", ""]).pid;
  const { call } = run({ run: "ended", runPid: ended });
  await assert.rejects(call("feedback", { text: "WISH: late" }), /the run that started this has ended/);
  assert.deepEqual(notes().filter(({ runId }) => runId === "ended"), []);
});

test("feedback without a recognized value keeps the earlier note", async () => {
  const { call } = run({ run: "kept" });
  await call("feedback", { text: "WISH: kept-note" });
  await assert.rejects(call("feedback", { text: "no label" }), /no feedback was recorded/);
  assert.deepEqual(notes().filter(({ runId }) => runId === "kept").map(({ note }) => note), ["WISH: kept-note"]);
});

test("an earlier run's feedback is taken out of the context", () => {
  const { filter } = run();
  const said = (text: string) => ({ type: "text", text });
  const toolCall = (name: string) => ({ type: "toolCall", name });
  const result = (toolName: string) => ({ role: "toolResult", toolName, content: [said(toolName)] });
  const assistant = (...content: { type: string; name?: string; text?: string }[]) => ({ role: "assistant", content });
  const earlier = [
    { role: "user", content: "first" },
    assistant(toolCall("feedback")),
    result("feedback"),
    assistant({ type: "thinking" }, toolCall("feedback")),
    result("feedback"),
    assistant(said("noted"), toolCall("feedback")),
    result("feedback"),
    assistant(toolCall("feedback"), toolCall("read")),
    result("feedback"),
    result("read"),
  ];
  const current = [{ role: "user", content: "second" }, assistant(toolCall("feedback")), result("feedback")];

  assert.deepEqual(filter({ messages: [...earlier, ...current] }), {
    messages: [
      { role: "user", content: "first" },
      assistant(said("noted")),
      assistant(toolCall("read")),
      result("read"),
      ...current,
    ],
  });
  assert.equal(filter({ messages: current }), undefined);
});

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

test("a question without a default is accepted", async () => {
  const { call, written } = run();
  const { default: _, ...without } = question;
  await call("ask_owner", { questions: [without] });
  assert.deepEqual(written(), { kind: "questions", questions: [without] });
});

test("once a lane definition is proposed, a breaking default is asked and no longer taken", async () => {
  const file = join(temp, "defaults.json");
  const { call, written } = run({
    definition: { lanes: {}, roles: {}, checks: [], files: [] }, defaults: { file, taken: [], replies: [] },
  });
  const saved = () => JSON.parse(readFileSync(file, "utf8")).map((entry: { question: string }) => entry.question);
  const breaking = { ...question, kind: "breaking" };
  assert.match(await call("ask_owner", { questions: [breaking] }), /Churn took these defaults:\n- outcome\.o1: Which\?/);
  assert.deepEqual([saved(), written()], [["Which?"], undefined]);

  const lane_definition = { operation: "remove", lane: "x", goal: "", stages: [], new_roles: [], checks: [], approvals: [] };
  await assert.rejects(call("propose_order", { ...order, lane_definition }), /outcome\.o1 is a breaking decision/);
  assert.equal(await call("ask_owner", { questions: [breaking] }), "accepted: questions");
  assert.deepEqual([saved(), written()], [[], { kind: "questions", questions: [breaking] }]);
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

// The launcher, with a stand-in for pi that loads the extension it is given and runs the scripted calls.
const standIn = join(temp, "pi.mjs");
writeFileSync(standIn, `#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
const script = JSON.parse(readFileSync(new URL("script.json", import.meta.url), "utf8"));
const args = process.argv.slice(2);
const tools = {};
const results = [];
const extension = await import(args[args.indexOf("-e") + 1]);
extension.default({ registerTool: (tool) => (tools[tool.name] = tool), on: () => {} });
for (const [name, params] of script.calls ?? []) {
  try {
    results.push((await tools[name].execute("c", params)).content[0].text);
  } catch (error) {
    results.push(error.message);
  }
}
const seen = { args, results, cwd: process.cwd(), env: process.env };
writeFileSync(new URL("seen.json", import.meta.url), JSON.stringify(seen));
if (script.sleep) await new Promise((done) => setTimeout(done, script.sleep));
const message = { role: "assistant", content: [], stopReason: "toolUse", ...script.message };
console.log(JSON.stringify({ type: "message_end", message }));
`, { mode: 0o700 });

const role: Role = {
  name: "curator", kind: "curator", instructions: "Curate.",
  harness: { type: "pi", model: "some/model", effort: "high" },
  guidance: [{ path: "A.md", text: "First." }, { path: "B.md", text: "Second." }],
  secrets: [], permissions: { access: "read", unlisted: "deny", allow: [], deny: ["Read(*.key)"] },
  limits: {} as Role["limits"], mcpServers: {}, skills: [], setupCommands: [], hooks: [],
};
const rules: CuratorRules = { mustAsk: ["public_name", "breaking"], publicNames: ["ERR_[A-Z]+"] };
const state = join(temp, "state");
const request = { paths: statePaths({ CHURN_STATE_DIR: state }), id: "r1", repo: app, prompt: "Request from the owner:\n\n@fix the answer", answers: [] as string[] };

/** One launch against the stand-in, and what the stand-in saw. */
async function launch(script: object, more: Partial<typeof request> = {}, as = role, asked = rules, limitMs?: number) {
  write("script.json", JSON.stringify(script));
  rmSync(join(temp, "seen.json"), { force: true });
  const { HOME } = process.env;
  process.env.HOME = join(temp, "home");
  const outcome = await runCurator(as, asked, { ...request, ...more }, { command: standIn, limitMs })
    .then((result) => ({ result, error: "" }), (error: Error) => ({ result: undefined, error: error.message }))
    .finally(() => (process.env.HOME = HOME));
  const file = join(temp, "seen.json");
  return { ...outcome, seen: existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined };
}

const valuesOf = (args: string[], flag: string) => args.flatMap((arg, i) => (args[i - 1] === flag ? [arg] : []));

test("pi gets what the role declares, and nothing of the caller's", async () => {
  process.env.CHURN_UNRELATED = "secret";
  const { seen } = await launch({ calls: [["read", { path: "../outside/secret.txt" }]] });
  delete process.env.CHURN_UNRELATED;
  const appended = valuesOf(seen.args, "--append-system-prompt");
  assert.deepEqual(appended.slice(0, 2), ["# A.md\n\nFirst.", "# B.md\n\nSecond."]);
  assert.match(appended[2]!, /owner decides[^]*- public_name: A name that[^]*- breaking: Whether[^]*`assumptions`\.$/);
  assert.deepEqual(seen.args, [
    "--mode", "json", "-p",
    "--no-extensions", "-e", fileURLToPath(new URL("../../src/curator.ts", import.meta.url)),
    "--no-builtin-tools", "--tools", "read,grep,find,ls,propose_order,propose_feature,ask_owner,feedback",
    "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files", "--no-approve",
    "--offline",
    "--system-prompt", "Curate.",
    ...appended.flatMap((text) => ["--append-system-prompt", text]),
    "--model", "some/model", "--thinking", "high",
    "--agent-dir", join(state, "pi-agent"),
    "--session-dir", join(state, "requests/r1"), "--session-id", "r1",
    "Request from the owner:\n\n@fix the answer",
  ]);
  assert.equal(seen.cwd, realpathSync(app));
  assert.equal(seen.env.HOME, join(temp, "home"));
  assert.equal(seen.env.CHURN_UNRELATED, undefined);
  assert.match(seen.results[0], /outside the repository/);

  const bare = { ...role, guidance: [], harness: { type: "pi", model: "some/model" } };
  const { args } = (await launch({}, {}, bare, { mustAsk: [], publicNames: [] })).seen;
  assert.deepEqual(valuesOf(args, "--append-system-prompt"), [""]);
  assert.ok(!args.includes("--thinking"));
});

test("accepted drafts and questions are returned, and a refused draft is an error", async () => {
  const good: [string, object, object][] = [
    ["propose_order", order, { kind: "order", order }],
    ["propose_feature", feature, { kind: "feature", feature }],
    ["ask_owner", { questions: [question] }, { kind: "questions", questions: [question] }],
  ];
  for (const [name, args, result] of good) {
    assert.deepEqual((await launch({ calls: [[name, args]] })).result, result);
  }
  const bad = { ...order, title: "Add ERR_NEW" };
  const refusal = await launch({ calls: [["propose_order", bad]], message: { stopReason: "stop" } });
  assert.match(refusal.seen.results[0], /"ERR_NEW" is a new public name/);
  assert.equal(refusal.result, undefined);
  assert.equal(refusal.error, "the curator ended without a draft or a question");
});

test("an answer continues the session and reaches the draft check", async () => {
  const first = await launch({});
  const draft = { ...order, title: "Add ERR_NEW", decided: [{ field: "title", text: "ERR_NEW" }] };
  const answers = ["Use ERR_NEW.", "-yes"];
  const prompt = "The owner answered:\n\n-yes";
  const second = await launch({ calls: [["propose_order", draft]] }, { prompt, answers });
  assert.deepEqual(second.result, { kind: "order", order: draft });
  for (const flag of ["--session-dir", "--session-id"]) {
    assert.deepEqual(valuesOf(second.seen.args, flag), valuesOf(first.seen.args, flag));
  }
  assert.equal(second.seen.args.at(-1), "The owner answered:\n\n-yes");
});

test("a run that fails says why", async () => {
  const model = await launch({ message: { stopReason: "error", errorMessage: "overloaded" } });
  assert.equal(model.error, "overloaded");
  const cut = await launch({ message: { stopReason: "length" } });
  assert.equal(cut.error, "the model stopped with reason length");
  const slow = await launch({ sleep: 30_000 }, {}, role, rules, 1000);
  assert.match(slow.error, /^pi was ended by SIGKILL/);
  const other = await launch({}, {}, { ...role, harness: { type: "claude", model: "m" } });
  assert.match(other.error, /harness must be pi, not claude/);
  const unruly = await launch({}, {}, { ...role, permissions: { ...role.permissions, deny: ["Read(!a)"] } });
  assert.match(unruly.error, /cannot apply the pattern/);
  const plain = await launch({}, { repo: outside });
  assert.match(plain.error, /git/);
  assert.deepEqual([other.seen, unruly.seen, plain.seen], [undefined, undefined, undefined]);
});
