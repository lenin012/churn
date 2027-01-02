// The owner console's writes, with the real CLI and a stand-in for the curator's pi.
import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, makeRepo, PROJECT_STATE_DIR, repo, root, TEST_LIMIT_MS, until,
} from "../env.ts";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { attach, type Context, type Pi, type Provider } from "../../assets/owner-console/attach.ts";
import { type Binding, fingerprint } from "../../assets/owner-console/binding.ts";
import { consoleClient, type Exec, type Outcome } from "../../assets/owner-console/client.ts";
import { alive, createRequest, openDb, requestRows, setRunner } from "../../src/db.ts";
import { writeShim } from "../../src/start.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { requestEnded, waking } from "../wait-state.ts";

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

const slice = (id: string) => ({
  id, title: `Slice ${id}`, kind: "feat", change: "Change it.", outcome: "It is changed.",
  proof: { check: "inspect", where: `${id}.ts`, shows: "the change" }, touches: [], adds: [`${id}.ts`], after: [],
});
const { title, need, evidence, decisions, decided } = draft;
const feature = { title, need, evidence, decisions, assumptions: [], decided, slices: [slice("s1"), slice("s2")] };

// It proposes a work order for a prompt that says DRAFT, a feature for one that says FEATURE, and asks otherwise.
const standIn = join(root, "pi.mjs");
writeFileSync(standIn, `#!/usr/bin/env node
const args = process.argv.slice(2);
const tools = {};
const extension = await import(args[args.indexOf("-e") + 1]);
extension.default({ registerTool: (tool) => (tools[tool.name] = tool), on: () => {} });
if (args.at(-1).includes("FEATURE")) await tools.propose_feature.execute("c", ${JSON.stringify(feature)});
else if (args.at(-1).includes("DRAFT")) await tools.propose_order.execute("c", ${JSON.stringify(draft)});
else await tools.ask_owner.execute("c", ${JSON.stringify({
  questions: [question, { field: "outcome.o1", question: "Why?", options: ["a", "b"], blocks: false }],
})});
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

const settled = async (console: Console, id: string) => {
  await until(() => requestEnded(id), `request ${id} to end`);
  const found = (await requests(console)).find((request) => request.request === id);
  assert.ok(found && found.state !== "running", JSON.stringify(found));
  return found;
};

/** Whether no request has a run left, and no order has a wake at work. */
function quiet() {
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    return requestRows(db).every((request) => request.state !== "running" || !alive(request.runnerPid)) &&
      db.prepare("SELECT order_id FROM orders").all().every((order) => !waking(order.order_id as string));
  } finally {
    db.close();
  }
}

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

// The menu, through the extension's `attach`, with stand-ins for Pi's UI and providers.

interface Dialog {
  kind: "select" | "confirm" | "input" | "editor" | "view";
  title: string;
  options?: string[];
  text?: string;
}

/** What the owner does at one dialog. */
type Step = (dialog: Dialog) => unknown;

const width = 40;
const widths = {
  truncateToWidth: (text: string, to: number) => text.slice(0, to),
  wrapTextWithAnsi: (text: string, to: number) => text.match(new RegExp(`.{1,${to}}`, "g")) ?? [""],
};

/** A console of its own, attached as Pi attaches it. */
function tui(parts: Partial<Binding> = {}) {
  const folder = mkdtempSync(join(root, "tui-"));
  for (const name of ["sessions", "snapshot"]) mkdirSync(join(folder, name));
  const bound: Omit<Binding, "fingerprint"> = {
    repo, factory: "t", account: "personal", side: "personal", route: { kind: "none", reason: "test" },
    config: CHURN_CONFIG_DIR!, state: CHURN_STATE_DIR!, churn, sessions: join(folder, "sessions"),
    snapshot: join(folder, "snapshot"), ...parts,
  };
  const calls: string[][] = [];
  const sent: string[] = [];
  const texts: string[] = [];
  const next: { lose?: boolean } = {};
  const handlers = new Map<string, (event: any, ctx: Context) => any>();
  const commands = new Map<string, (args: string, ctx: Context) => Promise<void>>();
  const stand: Provider = {
    id: "openai-codex", name: "stand", auth: {}, getModels: () => [],
    stream: () => sent.push("stream"),
    streamSimple: () => sent.push("streamSimple"),
  };
  const pi: Pi = {
    registerProvider: () => {},
    registerTool: () => {},
    registerCommand: (name, options) => void commands.set(name, options.handler),
    on: (event, handler) => void handlers.set(event, handler),
    async exec(command, args, options) {
      calls.push(args);
      if (args.includes("--text-file")) texts.push(readFileSync(args[args.indexOf("--text-file") + 1]!, "utf8"));
      const result = await exec(command, args, options);
      if (args[0] !== "curate" || !next.lose) return result;
      delete next.lose;
      return { stdout: "", stderr: "", code: 143, killed: true };
    },
  };
  process.env.CHURN_CONSOLE = JSON.stringify({ ...bound, fingerprint: fingerprint(bound) });
  try {
    attach(pi, [stand], [], widths);
  } finally {
    delete process.env.CHURN_CONSOLE;
  }

  const steps: Step[] = [];
  const dialogs: Dialog[] = [];
  const notices: string[] = [];
  const widgets: string[][] = [];
  const branch: ReturnType<Context["sessionManager"]["getBranch"]> = [];
  const ask = async (dialog: Dialog): Promise<any> => {
    dialogs.push(dialog);
    const step = steps.shift();
    assert.ok(step, `nothing was scripted for ${dialog.kind} "${dialog.title}"`);
    return step(dialog);
  };
  const ctx: Context = {
    mode: "tui",
    sessionManager: { getSessionId: () => "s", getBranch: () => branch },
    ui: {
      notify: (message) => void notices.push(message),
      setWidget: (_key, content) => void widgets.push(Array.isArray(content) ? content : content().render(200)),
      select: (title, options) => ask({ kind: "select", title, options }),
      confirm: (title, text) => ask({ kind: "confirm", title, text }),
      input: (title) => ask({ kind: "input", title }),
      editor: (title, text) => ask({ kind: "editor", title, text }),
      async custom<T>(factory: Parameters<Context["ui"]["custom"]>[0]) {
        let done: unknown;
        const component = factory({ requestRender() {} }, {}, { matches: (data, id) => data === id }, (value) => {
          done = value;
        });
        // Scrolls through the whole view, as the owner would.
        const lines: string[] = [];
        for (let page = 0; page < 20; page++) {
          const shown = component.render(width);
          for (const line of shown) assert.ok(line.length <= width, line);
          lines.push(...shown.slice(0, -1));
          component.handleInput("tui.select.pageDown");
        }
        const more = await ask({ kind: "view", title: lines[0]!, text: lines.join("") });
        component.handleInput(more ? "tui.select.confirm" : "tui.select.cancel");
        return done as T;
      },
    },
  };

  /** Runs `/churn` with these steps, which end at its menu with Close. */
  const run = async (...script: Step[]) => {
    steps.push(...script, choose("Close"));
    await commands.get("churn")!("", ctx);
    assert.deepEqual(steps, []);
  };
  /** The command and the request of each write. */
  const writes = () => calls.filter((args) => args[0] === "curate").map((args) => args[1]);
  return { ctx, handlers, run, calls, sent, texts, next, dialogs, notices, widgets, branch, writes };
}

const choose = (wanted: string | RegExp): Step => ({ options }) => {
  const found = options!.find((option) => (typeof wanted === "string" ? option === wanted : wanted.test(option)));
  assert.ok(found, `${wanted} is not among ${options!.join(", ")}`);
  return found;
};
const reply = (value: unknown): Step => () => value;
const item = (state: string, request: string) => new RegExp(`^${state}: .*\\[${request.slice(0, 8)}\\]$`);

/** A request that waits, made beside the menu. */
async function made(text: string, external = false) {
  const console = open();
  const { request } = applied(await console.client.submit(text, { external }));
  return { console, row: await settled(console, request) };
}

test("opening reads the floor, writes nothing and calls no provider", { timeout: TEST_LIMIT_MS }, async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const console = tui();
  await console.handlers.get("session_start")!({}, console.ctx);
  assert.match(console.widgets.at(-1)!.join("\n"), /waiting \d+ · running \d+ · asked \d+/);
  t.mock.timers.tick(15_000);
  await until(() => console.widgets.length === 2, "the widget to be refreshed");
  console.handlers.get("session_shutdown")!({}, console.ctx);
  const reads = console.calls.length;
  t.mock.timers.tick(15_000);
  assert.equal(console.calls.length, reads);
  assert.ok(console.calls.every((args) => args[0] === "driver-floor"));
  assert.deepEqual(console.sent, []);
});

test("a typed request is submitted, and a question that arrives meanwhile waits", { timeout: TEST_LIMIT_MS }, async () => {
  const console = tui();
  let other = "";
  await console.run(
    choose("New request"),
    choose("Type it"),
    async () => {
      other = (await made("meanwhile")).row.request;
      return awkward;
    },
    (dialog) => {
      assert.match(dialog.text!, /Origin: owner\nRequest: new\nRevision: none$/);
      return true;
    },
    ({ options }) => {
      assert.ok(options!.some((option) => item("asked", other).test(option)), options!.join(", "));
      return "Refresh";
    },
  );
  assert.deepEqual(console.texts, [awkward]);
  const submitted = /done: request (\S+)/.exec(console.notices.join("\n"))![1]!;
  assert.equal((await settled(open(), submitted)).text, awkward);
});

test("a question is shown whole, and the answer is the owner's exact text", { timeout: TEST_LIMIT_MS }, async () => {
  const { console: client, row } = await made("answer me");
  const console = tui();
  const answer = `DRAFT ${awkward}`;
  await console.run(
    choose(item("asked", row.request)),
    (dialog) => {
      for (const part of ["Which?", "43 | 44", "default: 43", "Why?", "a | b"]) assert.ok(dialog.text!.includes(part), part);
      assert.ok(!dialog.text!.includes("undefined"));
      return true;
    },
    choose("Answer"),
    (dialog) => {
      assert.equal(dialog.text, "");
      return answer;
    },
    reply(true),
  );
  assert.deepEqual(console.texts, [answer]);
  assert.equal((await settled(client, row.request)).state, "drafted");
});

test("a draft that is replaced while the owner writes is shown again, and nothing is sent", { timeout: TEST_LIMIT_MS }, async () => {
  const { console: client, row } = await made("DRAFT revise me");
  const console = tui();
  await console.run(
    choose(item("drafted", row.request)),
    reply(true),
    choose("Revise"),
    async () => {
      applied(await client.client.answer(row.request, row.revision!, "DRAFT from elsewhere"));
      await settled(client, row.request);
      return "too late";
    },
    reply(true),
    reply(true),
    choose("Revise"),
    (dialog) => {
      assert.equal(dialog.text, "too late");
      return "DRAFT now";
    },
    reply(true),
  );
  assert.match(console.notices.join("\n"), /changed since you opened it: nothing was sent/);
  assert.deepEqual(console.texts, ["DRAFT now"]);
  await settled(client, row.request);
});

test("a full order and a full feature can be read", { timeout: TEST_LIMIT_MS }, async () => {
  for (const [text, parts] of [
    ["DRAFT view", [draft.need, "A new file holds it.", "The answer is 43."]],
    ["FEATURE view", ["Slice s1", "Slice s2", "s2.ts"]],
  ] as const) {
    // External, so that no draft is handed in by itself.
    const { row } = await made(text, true);
    const console = tui();
    await console.run(choose(item("drafted", row.request)), reply(false));
    const view = console.dialogs.find((dialog) => dialog.kind === "view")!;
    for (const part of parts) assert.ok(view.text!.includes(part), `${part} is not in ${view.text}`);
    assert.deepEqual(console.writes(), []);
  }
});

test("a file and the assistant's message are external, and only the owner hands in", { timeout: TEST_LIMIT_MS }, async () => {
  writeFileSync(join(repo, "..", "idea.txt"), "DRAFT from a file");
  const console = tui();
  await console.run(
    choose("New request"), choose("From a file"), reply("../idea.txt"), reply(false), reply(true),
  );
  const first = /done: request (\S+)/.exec(console.notices.join("\n"))![1]!;
  const row = await settled(open(), first);
  assert.deepEqual([row.origin, row.state], ["external", "drafted"]);

  await console.run(choose(item("drafted", first)), reply(true), choose("Hand in"), (dialog) => {
    assert.match(dialog.text!, new RegExp(`Origin: external\\nRequest: ${first}\\nRevision: ${row.revision}`));
    return true;
  });
  assert.match(console.notices.at(-1)!, /done: request .*, orders /);

  console.branch.push({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "an idea" }] } });
  await console.run(
    choose("New request"), choose("From the assistant's last message"),
    (dialog) => `${dialog.text}, edited`,
    reply(true),
  );
  const call = console.calls.findLast((args) => args[1] === "new")!;
  assert.ok(call.includes("--external"));
  assert.equal(console.texts.at(-1), "an idea, edited");
});

test("New request is first, and the assistant's message is submitted only on a yes", { timeout: TEST_LIMIT_MS }, async () => {
  const console = tui();
  console.branch.push({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "a change" }] } });
  const fromAssistant = [choose("New request"), choose("From the assistant's last message")];
  await console.run(...fromAssistant, reply(undefined));
  await console.run(...fromAssistant, reply("a change"), reply(false));
  assert.equal(console.dialogs[0]!.options![0], "New request");
  assert.deepEqual(console.writes(), []);
});

test("a refusal and an unknown outcome differ, and the unknown one is retried with its key",{ timeout: TEST_LIMIT_MS }, async () => {
  const console = tui();
  console.next.lose = true;
  await console.run(choose("New request"), choose("Type it"), reply("only once"), reply(true));
  assert.match(console.notices.at(-1)!, /outcome unknown/);
  const before = (await requests(open())).length;

  await console.run(choose(/^unknown write: curate new/), choose("Retry with the same key"), reply(true));
  assert.match(console.notices.at(-1)!, /done: request/);
  assert.equal((await requests(open())).length, before);
  const keys = console.calls.filter((args) => args[1] === "new").map((args) => args[args.indexOf("--key") + 1]);
  assert.deepEqual(keys, [keys[0], keys[0]]);

  const config = join(CHURN_CONFIG_DIR!, "config.yaml");
  const saved = readFileSync(config, "utf8");
  writeFileSync(config, `${saved}\n`);
  try {
    await console.run(choose("New request"), choose("Type it"), reply("refused"), reply(true));
    assert.match(console.notices.at(-1)!, /refused: Churn changed/);
  } finally {
    writeFileSync(config, saved);
  }
});

test("a request whose curator was killed is shown with the command that recovers it", { timeout: TEST_LIMIT_MS }, async () => {
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  const request = createRequest(db, { repo, text: "killed" });
  setRunner(db, request, spawnSync(process.execPath, ["-e", ""]).pid);
  db.close();
  const console = tui();
  await console.run(choose(item("run ended", request)), (dialog) => {
    assert.ok(dialog.text!.includes("churn curate list --json"), dialog.text);
    return true;
  });
  assert.deepEqual(console.writes(), []);

  const listed = await exec(churn, ["curate", "list", "--json"], { cwd: repo, timeout: TEST_LIMIT_MS });
  assert.equal(listed.code, 0, listed.stderr);
  await console.run(choose(item("failed", request)), reply(true), choose("Retry with an answer"), reply(undefined));
});

test("a fresh console shows the same open items, and one without a side only reads",{ timeout: TEST_LIMIT_MS }, async () => {
  const { console: client, row } = await made("still open");
  // Earlier tests left runs behind, and one that ends would add an item.
  await until(quiet, "every run to end");
  assert.ok((await requests(client)).every(({ state }) => state !== "running"));
  const seen: string[][] = [];
  for (const console of [tui(), tui(), tui({ side: null })]) {
    await console.run();
    // Not the orders, which their foreman may still change.
    seen.push(console.dialogs[0]!.options!.filter((option) => /^(asked|drafted|failed|New request)/.test(option)));
  }
  assert.ok(seen[0]!.some((option) => item("asked", row.request).test(option)));
  assert.deepEqual(seen[1], seen[0]);
  assert.equal(seen[2]!.includes("New request"), false);

  const readOnly = tui({ side: null });
  await readOnly.run(choose(item("asked", row.request)), reply(true));
  assert.match(readOnly.notices.at(-1)!, /read only/);
  assert.deepEqual(readOnly.writes(), []);
});
