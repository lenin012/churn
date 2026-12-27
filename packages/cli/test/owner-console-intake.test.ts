// The owner console's writes, with the real CLI and a stand-in for the curator's pi.
import { CHURN_CONFIG_DIR, CHURN_STATE_DIR, makeRepo, repo, root, TEST_LIMIT_MS, until } from "./env.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { type Binding, fingerprint } from "../assets/owner-console/binding.ts";
import { consoleClient, type Exec, type Outcome } from "../assets/owner-console/client.ts";
import { writeShim } from "../src/start.ts";
import { foremanFactory } from "./foreman-factory.ts";

makeRepo({
  ...foremanFactory(),
  "src/a.ts": "export const answer = 42;\n",
  ".factory/workers/curator/worker.md": `---
description: The curator of the test factory.
harness:
  type: pi
  model: fake/fake
---
You are the curator of the test factory.
`,
});

const signIn = join(root, "sign-in");
mkdirSync(signIn);
writeFileSync(join(signIn, "auth.json"), '{"synthetic":true}');
writeFileSync(join(CHURN_CONFIG_DIR!, "config.yaml"), JSON.stringify({
  side: "personal",
  factories: [{ path: repo }],
  trees: [{ path: root, accounts: ["personal"] }],
  accounts: { personal: { piSignInDir: signIn } },
}));

const question = { field: "outcome.o1", question: "Which?", options: ["43", "44"], default: "43", blocks: true };
const draft = {
  title: "Change the answer",
  kind: "fix",
  need: "The answer is wrong.",
  evidence: [{ claim: "The answer is 42.", file: "src/a.ts", quote: "export const answer = 42;" }],
  outcome: [{ id: "o1", text: "The answer is 43." }],
  acceptance: [{ outcome: "o1", check: "inspect", where: "src/a.ts", shows: "43" }],
  scope: { change: ["src/a.ts"], add: ["new.ts"], leave: [] },
  decisions: { follows: [], needs_adr: null },
  assumptions: [{ field: "scope.add", kind: "internal", text: "A new file holds it." }],
  decided: [],
};

// It proposes a work order for a prompt that says DRAFT, and asks otherwise.
const standIn = join(root, "pi.mjs");
writeFileSync(standIn, `#!/usr/bin/env node
const args = process.argv.slice(2);
const tools = {};
const extension = await import(args[args.indexOf("-e") + 1]);
extension.default({ registerTool: (tool) => (tools[tool.name] = tool) });
if (args.at(-1).includes("DRAFT")) await tools.propose_order.execute("c", ${JSON.stringify(draft)});
else await tools.ask_owner.execute("c", ${JSON.stringify({ questions: [question] })});
console.log(JSON.stringify({ type: "message_end", message: { role: "assistant", content: [], stopReason: "toolUse" } }));
`, { mode: 0o700 });
process.env.CHURN_PI = standIn;

const churn = join(CHURN_STATE_DIR!, "bin", "churn");
mkdirSync(join(CHURN_STATE_DIR!, "bin"), { recursive: true });
writeShim(churn);

const exec: Exec["exec"] = (command, args, options) =>
  new Promise((resolve) => {
    execFile(command, args, { ...options, encoding: "utf8" }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
      resolve({ stdout, stderr, code, killed: Boolean(error?.killed) });
    });
  });

/** A console of its own, with what it ran. `next` changes what the next call does. */
function open(parts: Partial<Binding> = {}) {
  const folder = mkdtempSync(join(root, "console-"));
  for (const name of ["sessions", "snapshot"]) mkdirSync(join(folder, name));
  const bound: Omit<Binding, "fingerprint"> = {
    repo, factory: "t", account: "personal", side: "personal", route: { kind: "none", reason: "test" },
    config: CHURN_CONFIG_DIR!, state: CHURN_STATE_DIR!, churn, sessions: join(folder, "sessions"),
    snapshot: join(folder, "snapshot"), ...parts,
  };
  const calls: string[][] = [];
  const texts: { mode: number; text: string }[] = [];
  const next: { lose?: "after" | "before" } = {};
  const pi: Exec = {
    async exec(command, args, options) {
      calls.push(args);
      const file = args[args.indexOf("--text-file") + 1];
      if (args.includes("--text-file")) texts.push({ mode: statSync(file!).mode & 0o777, text: readFileSync(file!, "utf8") });
      const { lose } = next;
      delete next.lose;
      const result = lose === "before" ? undefined : await exec(command, args, options);
      return lose ? { stdout: "", stderr: "", code: 143, killed: true } : result!;
    },
  };
  const client = consoleClient(pi, { ...bound, fingerprint: fingerprint(bound) });
  /** Every file that the console has on disk. */
  const files = () =>
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name));
  return { client, calls, texts, next, files };
}

type Console = ReturnType<typeof open>;

function applied(outcome: Outcome | undefined) {
  assert.equal(outcome?.kind, "applied", JSON.stringify(outcome));
  return (outcome as Extract<Outcome, { kind: "applied" }>).result;
}

const requests = async ({ client }: Console) => (await client.readFloor()).requests;

const settled = (console: Console, id: string) =>
  until(async () => {
    const found = (await requests(console)).find((request) => request.request === id);
    return found && found.state !== "running" && found;
  }, `request ${id} to end`);

const awkward = 'Say "43" and \'42\'.\n  $(echo no) `no`; rm -rf x\n';

test("a submission stores the exact text and its origin, and leaves no text on disk", { timeout: TEST_LIMIT_MS }, async () => {
  const console = open();
  for (const external of [false, true]) {
    const { request } = applied(await console.client.submit(awkward, { external }));
    const found = await settled(console, request);
    assert.deepEqual([found.text, found.origin], [awkward, external ? "external" : "owner"]);
    const call = console.calls.find((args) => args[1] === "new" && args.includes("--external") === external)!;
    assert.deepEqual(call.slice(0, 3), ["curate", "new", "--text-file"]);
    assert.ok(call.includes("--repo") && call.includes("--key"));
    assert.equal(call.join(" ").includes("echo no"), false);
  }
  assert.deepEqual(console.texts, [{ mode: 0o600, text: awkward }, { mode: 0o600, text: awkward }]);
  assert.deepEqual(console.files(), []);
});

test("a lost response is retried to the same request, and changed or new text is another", { timeout: TEST_LIMIT_MS }, async () => {
  const console = open();
  const before = (await requests(console)).length;
  console.next.lose = "after";
  assert.equal((await console.client.submit("once, please"))?.kind, "unknown");
  const [pending, ...more] = console.client.pending();
  assert.deepEqual(more, []);
  assert.deepEqual([pending!.command, pending!.request, pending!.origin], ["curate new", null, "owner"]);
  const [record] = console.files();
  assert.equal(console.files().length, 1);
  assert.equal(statSync(record!).mode & 0o777, 0o600);
  assert.equal(readFileSync(record!, "utf8").includes("once, please"), false);

  const retried = applied(await console.client.submit("once, please", { retry: pending!.key }));
  assert.equal((await requests(console)).length, before + 1);
  assert.equal((await settled(console, retried.request)).text, "once, please");
  assert.deepEqual(console.client.pending(), []);

  console.next.lose = "after";
  await console.client.submit("twice");
  const [old] = console.client.pending();
  const changed = applied(await console.client.submit("twice, changed", { retry: old!.key }));
  const again = applied(await console.client.submit("twice"));
  assert.notEqual(changed.request, again.request);
  assert.equal((await requests(console)).length, before + 4);
  const keys = console.calls.filter((args) => args[1] === "new").map((args) => args[args.indexOf("--key") + 1]);
  assert.equal(new Set(keys).size, 4);
  assert.deepEqual(console.client.pending().map((operation) => operation.key), [old!.key]);
});

test("a second activation while a write is in flight does nothing", { timeout: TEST_LIMIT_MS }, async () => {
  const console = open();
  const before = (await requests(console)).length;
  const [first, second] = await Promise.all([console.client.submit("double"), console.client.submit("double")]);
  assert.equal(second, undefined);
  const { request } = applied(first);
  assert.equal((await requests(console)).length, before + 1);
  await settled(console, request);
});

test("an answer and a hand-in are guarded, and a stale revision is refused", { timeout: TEST_LIMIT_MS }, async () => {
  const console = open();
  const { request } = applied(await console.client.submit("which?"));
  const asked = await settled(console, request);

  console.next.lose = "after";
  assert.equal((await console.client.answer(request, asked.revision!, "DRAFT it"))?.kind, "unknown");
  // The same answer finds its own key again.
  assert.deepEqual(applied(await console.client.answer(request, asked.revision!, "DRAFT it")), { request });
  const drafted = await settled(console, request);
  assert.equal(drafted.state, "drafted");

  const stale = await console.client.answer(request, asked.revision!, "too late");
  assert.deepEqual(stale, { kind: "refused", reason: `request ${request} has changed since it was read` });
  assert.equal((await console.client.handIn(request, asked.revision!))?.kind, "refused");
  assert.deepEqual(console.files(), []);

  const made = applied(await console.client.handIn(request, drafted.revision!));
  assert.equal(made.orders!.length, 1);
  const call = console.calls.findLast((args) => args[1] === "hand-in")!;
  assert.deepEqual(call.slice(0, 3), ["curate", "hand-in", request]);
  for (const option of ["--repo", "--if-current", "--key"]) assert.ok(call.includes(option), option);
});

test("a refused retry stays unknown until the owner drops it", { timeout: TEST_LIMIT_MS }, async () => {
  const console = open();
  console.next.lose = "before";
  assert.equal((await console.client.handIn("no-such-request", "stale"))?.kind, "unknown");
  const [pending] = console.client.pending();
  const retry = await console.client.handIn("no-such-request", "stale");
  assert.equal(retry?.kind, "unknown");
  assert.deepEqual(console.client.pending(), [pending]);
  console.client.forget(pending!.key);
  assert.deepEqual(console.client.pending(), []);
});

test("without a side, or with a changed config, nothing is written", async () => {
  const unsided = open({ side: null });
  assert.equal((await unsided.client.submit("no"))?.kind, "refused");
  assert.equal((await unsided.client.answer("r", "v", "no"))?.kind, "refused");
  assert.equal((await unsided.client.handIn("r", "v"))?.kind, "refused");
  assert.deepEqual([unsided.calls, unsided.files()], [[], []]);

  const changed = open();
  const config = join(CHURN_CONFIG_DIR!, "config.yaml");
  const before = readFileSync(config, "utf8");
  writeFileSync(config, `${before}\n`);
  try {
    const outcome = await changed.client.submit("no");
    assert.match((outcome as { reason: string }).reason, /Churn changed/);
    assert.deepEqual([changed.calls, changed.files()], [[], []]);
  } finally {
    writeFileSync(config, before);
  }
});

test("a floor of another repository, or one that cannot be read, is refused", async () => {
  await assert.rejects(open({ repo: root }).client.readFloor());
  const console = open();
  console.next.lose = "before";
  await assert.rejects(console.client.readFloor());
});
