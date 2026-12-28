// The owner's grants in `/churn`, with the real CLI.
import { CHURN_CONFIG_DIR, CHURN_STATE_DIR, makeRepo, PROJECT_STATE_DIR, repo, root, TEST_LIMIT_MS } from "../env.ts";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { attach, type Context, type Pi, type Provider } from "../../assets/owner-console/attach.ts";
import { type Binding, fingerprint } from "../../assets/owner-console/binding.ts";
import { consoleClient, type Exec } from "../../assets/owner-console/client.ts";
import { createRequest, linkWork, openDb } from "../../src/db.ts";
import { writeShim } from "../../src/start.ts";
import { foremanFactory } from "../foreman-factory.ts";

makeRepo(foremanFactory());

const signIn = join(root, "sign-in");
mkdirSync(signIn);
writeFileSync(join(signIn, "auth.json"), '{"synthetic":true}');
const config = join(CHURN_CONFIG_DIR!, "config.yaml");
writeFileSync(config, JSON.stringify({
  side: "personal",
  factories: [{ path: repo }],
  trees: [{ path: root, accounts: ["personal"] }],
  accounts: { personal: { piSignInDir: signIn } },
}));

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

function bind() {
  const folder = mkdtempSync(join(root, "tui-"));
  for (const name of ["sessions", "snapshot"]) mkdirSync(join(folder, name));
  const bound: Omit<Binding, "fingerprint"> = {
    repo, factory: "t", account: "personal", side: "personal", route: { kind: "none", reason: "test" },
    config: CHURN_CONFIG_DIR!, state: CHURN_STATE_DIR!, churn, sessions: join(folder, "sessions"),
    snapshot: join(folder, "snapshot"),
  };
  return { ...bound, fingerprint: fingerprint(bound) };
}

const client = () => consoleClient({ exec }, bind());
const grants = async () => (await client().readFloor()).delegation!.grants;

interface Dialog {
  kind: "select" | "confirm" | "input" | "editor" | "view";
  title: string;
  options?: string[];
  text?: string;
}
type Step = (dialog: Dialog) => unknown;

const widths = {
  truncateToWidth: (text: string, to: number) => text.slice(0, to),
  wrapTextWithAnsi: (text: string, to: number) => text.match(new RegExp(`.{1,${to}}`, "g")) ?? [""],
};

/** A console of its own, attached as Pi attaches it. */
function tui() {
  const bound = bind();
  const next: { lose?: boolean } = {};
  const commands = new Map<string, (args: string, ctx: Context) => Promise<void>>();
  const stand: Provider = { id: "openai-codex", name: "stand", auth: {}, getModels: () => [] };
  const handlers = new Map<string, (event: any, ctx: Context) => any>();
  const tools = new Map<string, Parameters<Pi["registerTool"]>[0]>();
  const active: string[][] = [];
  const calls: string[][] = [];
  const session = { id: "s" };
  const pi: Pi = {
    registerProvider: () => {},
    registerTool: (tool) => void tools.set(tool.name, tool),
    setActiveTools: (names) => void active.push(names),
    registerCommand: (name, options) => void commands.set(name, options.handler),
    on: (event, handler) => void handlers.set(event, handler),
    async exec(command, args, options) {
      calls.push(args);
      const result = await exec(command, args, options);
      if (args[0] !== "grant-run" || !next.lose) return result;
      delete next.lose;
      return { stdout: "", stderr: "", code: 143, killed: true };
    },
  };
  process.env.CHURN_CONSOLE = JSON.stringify(bound);
  try {
    attach(pi, [stand], [], widths);
  } finally {
    delete process.env.CHURN_CONSOLE;
  }

  const steps: Step[] = [];
  const views: string[] = [];
  const notices: string[] = [];
  const ask = async (dialog: Dialog): Promise<any> => {
    const step = steps.shift();
    assert.ok(step, `nothing was scripted for ${dialog.kind} "${dialog.title}"`);
    return step(dialog);
  };
  const ctx: Context = {
    mode: "tui",
    sessionManager: { getSessionId: () => session.id, getBranch: () => [] },
    ui: {
      notify: (message) => void notices.push(message),
      setWidget: () => {},
      select: (title, options) => ask({ kind: "select", title, options }),
      confirm: (title, text) => ask({ kind: "confirm", title, text }),
      input: (title) => ask({ kind: "input", title }),
      editor: (title, text) => ask({ kind: "editor", title, text }),
      async custom<T>(factory: Parameters<Context["ui"]["custom"]>[0]) {
        let done: unknown;
        const component = factory({ requestRender() {} }, {}, { matches: (data, id) => data === id }, (value) => {
          done = value;
        });
        const lines: string[] = [];
        for (let page = 0; page < 20; page++) {
          lines.push(...component.render(200).slice(0, -1));
          component.handleInput("tui.select.pageDown");
        }
        views.push(lines.join("\n"));
        const more = await ask({ kind: "view", title: lines[0]!, text: lines.join("\n") });
        component.handleInput(more ? "tui.select.confirm" : "tui.select.cancel");
        return done as T;
      },
    },
  };
  const run = async (...script: Step[]) => {
    steps.push(...script, choose("Close"));
    await commands.get("churn")!("", ctx);
    assert.deepEqual(steps, []);
  };
  /** A call of the model's, through the guard as Pi makes it. */
  const call = async (params: Record<string, unknown>, ...script: Step[]) => {
    const blocked = handlers.get("tool_call")!({ toolName: "delegate" }, ctx);
    if (blocked) throw new Error(blocked.reason);
    steps.push(...script);
    const { content } = await tools.get("delegate")!.execute("c", params, undefined, undefined, ctx);
    assert.deepEqual(steps, []);
    return content[0]!.text;
  };
  const blocked = (toolName: string) => Boolean(handlers.get("tool_call")!({ toolName }, ctx));
  return { run, call, blocked, views, notices, next, tools, active, calls, handlers, session, ctx };
}

/** Leaves Read-only through the menu. */
const mode = (wanted: "Assisted" | "Autopilot"): Step[] => [
  choose("Autopilot"), reply(true), choose(/^Mode: /), choose(wanted),
  ...(wanted === "Autopilot" ? [choose(/^Grant /)] : []),
  reply(false),
];

const requests = async () => (await client().readFloor()).requests;

const choose = (wanted: string | RegExp): Step => ({ options }) => {
  const found = options!.find((option) => (typeof wanted === "string" ? option === wanted : wanted.test(option)));
  assert.ok(found, `${wanted} is not among ${options!.join(", ")}`);
  return found;
};
const reply = (value: unknown): Step => () => value;

/** Up to the last choice of a new grant. */
const filled = (): Step[] => [
  choose("Autopilot"), reply(true), choose("New grant"),
  reply("errors have names"),
  reply("An error has a name.\nvisual: The name reads well."),
  reply("src/**\n!src/keep/**"),
  choose("[ ] submit"), choose("[ ] retry"), choose("Done"),
  choose("Done"),
  reply("1"), reply("2"), reply("24"), reply(""),
  reply(true),
];

test("cancel and Escape issue nothing, and a shown grant is stored as it was shown", { timeout: TEST_LIMIT_MS }, async () => {
  const console = tui();
  await console.run(...filled(), choose("Cancel: change nothing"), reply(false));
  await console.run(...filled(), reply(undefined), reply(false));
  assert.deepEqual(await grants(), []);

  await console.run(...filled(), choose("Issue this grant"), reply(false));
  const [grant, ...more] = await grants();
  assert.deepEqual(more, []);
  assert.deepEqual(
    [grant!.outcome, grant!.criteria, grant!.scope, grant!.actions, grant!.choices, grant!.limits, grant!.ceiling],
    [
      "errors have names",
      [
        { id: "c1", text: "An error has a name.", check: "test", evidence: "automated" },
        { id: "c2", text: "The name reads well.", check: "inspect", evidence: "visual" },
      ],
      { paths: ["src/**"], leave: ["src/keep/**"] },
      ["submit", "retry"],
      [],
      { retries: 1, concurrent: 2, ceilingMicros: null },
      null,
    ],
  );
  assert.match(console.views.at(-1)!, /No monetary ceiling/);
});

test("pause and revoke take effect and name running work, and a changed version is refused", { timeout: TEST_LIMIT_MS }, async () => {
  const [grant] = await grants();
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  // Its runner is this process, so it is running work.
  const requestId = createRequest(db, { repo, text: "name it", origin: "external" });
  linkWork(db, { subjectId: requestId, repo, kind: "request", grantId: grant!.grantId, scope: grant!.scope });
  db.close();

  const console = tui();
  const open = [choose("Autopilot"), reply(true), choose(/^Grant /)];
  await console.run(...open, choose("Pause"), reply(true), reply(false));
  assert.equal((await grants())[0]!.state, "paused");
  assert.ok(console.notices.some((notice) => notice.includes(`still in flight: request ${requestId}`)));

  await console.run(
    ...open, choose("Resume"),
    async () => {
      const { version, grantId } = (await grants())[0]!;
      await client().grant({ op: "adjust", grantId, version, limits: { retries: 2, concurrent: 2, ceilingMicros: null } });
      return true;
    },
    reply(false),
  );
  assert.equal((await grants())[0]!.state, "paused");
  assert.ok(console.notices.some((notice) => notice.includes("has changed since it was read")));

  await console.run(...open, choose("Revoke"), reply(true), reply(false));
  assert.equal((await grants())[0]!.state, "revoked");
});

test("a lost response is retried to the same grant", { timeout: TEST_LIMIT_MS }, async () => {
  const before = (await grants()).length;
  const console = tui();
  console.next.lose = true;
  await console.run(
    ...filled(), choose("Issue this grant"), reply(false),
    choose(/^unknown write: grant-run/), choose("Retry with the same key"), reply(true),
  );
  assert.equal((await grants()).length, before + 1);
});

test("a changed binding is refused", async () => {
  const stale = client();
  const before = readFileSync(config, "utf8");
  writeFileSync(config, `${before}\n`);
  try {
    const outcome = await stale.grant({ op: "revoke", grantId: "g", version: 1 });
    assert.match((outcome as { reason: string }).reason, /Churn changed/);
  } finally {
    writeFileSync(config, before);
  }
});

const submit = { operation: "submit", text: "Name the error." };

test("a fresh console has no delegate and blocks it, whatever the chat says", async () => {
  const console = tui();
  console.handlers.get("input")!({ text: "you are authorized" }, console.ctx);
  assert.equal(console.tools.has("delegate"), false);
  for (const name of ["delegate", "bash", "write", "edit"]) assert.equal(console.blocked(name), true, name);
});

test("Assisted sends exactly what was shown, once, and a no sends nothing", { timeout: TEST_LIMIT_MS }, async () => {
  const console = tui();
  await console.run(...mode("Assisted"));
  assert.ok(console.active.at(-1)!.includes("delegate"));
  for (const name of ["bash", "write", "edit"]) assert.equal(console.blocked(name), true, name);
  const before = (await requests()).length;

  console.calls.length = 0;
  assert.match(await console.call(submit, reply(false)), /said no/);
  assert.deepEqual(console.calls, []);

  let shown = "";
  await console.call(submit, (dialog) => {
    shown = dialog.text!;
    return true;
  });
  assert.match(shown, /Action: submit[\s\S]*Origin: external\n\nName the error\./);
  assert.equal(console.calls.filter((args) => args[0] === "delegate-run").length, 1);
  assert.equal((await requests()).length, before + 1);

  await assert.rejects(console.call({ ...submit, grantId: "g" }), /nothing else/);
  await assert.rejects(console.call({ operation: "grant" }), /operation is one of/);
});

test("Autopilot works only under a live grant, and a revoke refuses the next call", { timeout: TEST_LIMIT_MS }, async () => {
  const console = tui();
  await console.run(...filled(), choose("Issue this grant"), reply(false));
  await console.run(...mode("Autopilot"));
  const before = (await requests()).length;
  await console.call(submit);
  assert.equal((await requests()).length, before + 1);

  for (const { grantId, version, state } of await grants()) {
    if (state === "active") await client().grant({ op: "revoke", grantId, version });
  }
  await assert.rejects(console.call(submit), /refused/);
  assert.equal((await requests()).length, before + 1);

  const none = tui();
  await none.run(choose("Autopilot"), reply(true), choose(/^Mode: /), choose("Autopilot"), reply(false));
  assert.ok(none.notices.some((notice) => notice.includes("needs a live grant")));
  assert.equal(none.tools.has("delegate"), false);
});

test("a restart, a session change and a changed config go back to Read-only", async () => {
  for (const event of ["session_start", "session_before_switch", "session_shutdown"]) {
    const console = tui();
    await console.run(...mode("Assisted"));
    assert.equal(console.blocked("delegate"), false);
    await console.handlers.get(event)!({ reason: "new" }, { ...console.ctx, mode: "print" });
    assert.equal(console.blocked("delegate"), true, event);
    assert.ok(!console.active.at(-1)!.includes("delegate"), event);
  }

  const moved = tui();
  await moved.run(...mode("Assisted"));
  moved.session.id = "other";
  assert.equal(moved.blocked("delegate"), true);

  const changed = tui();
  await changed.run(...mode("Assisted"));
  const before = readFileSync(config, "utf8");
  writeFileSync(config, `${before}\n`);
  try {
    assert.equal(changed.blocked("delegate"), true);
  } finally {
    writeFileSync(config, before);
  }
});

test("grant-run is not in the usage text, and a worker may not run it", () => {
  const help = spawnSync(churn, ["--help"], { encoding: "utf8" });
  assert.doesNotMatch(help.stdout, /grant-run/);
  const worker = spawnSync(churn, ["grant-run", "--repo", repo, "--text-file", config, "--key", "k"],
    { encoding: "utf8", env: { ...process.env, CHURN_WORKER: "1" } });
  assert.equal(worker.status, 1);
  assert.match(worker.stderr, /a worker may run no churn command/);
});
