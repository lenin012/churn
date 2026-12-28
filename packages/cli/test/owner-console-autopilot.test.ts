// The owner's grants in `/churn`, with the real CLI.
import { CHURN_CONFIG_DIR, CHURN_STATE_DIR, makeRepo, PROJECT_STATE_DIR, repo, root, TEST_LIMIT_MS } from "./env.ts";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { attach, type Context, type Pi, type Provider } from "../assets/owner-console/attach.ts";
import { type Binding, fingerprint } from "../assets/owner-console/binding.ts";
import { consoleClient, type Exec } from "../assets/owner-console/client.ts";
import { createRequest, linkWork, openDb } from "../src/db.ts";
import { writeShim } from "../src/start.ts";
import { foremanFactory } from "./foreman-factory.ts";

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
  const pi: Pi = {
    registerProvider: () => {},
    registerTool: () => {},
    registerCommand: (name, options) => void commands.set(name, options.handler),
    on: () => {},
    async exec(command, args, options) {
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
    sessionManager: { getSessionId: () => "s", getBranch: () => [] },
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
  return { run, views, notices, next };
}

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

test("grant-run is not in the usage text, and a worker may not run it", () => {
  const help = spawnSync(churn, ["--help"], { encoding: "utf8" });
  assert.doesNotMatch(help.stdout, /grant-run/);
  const worker = spawnSync(churn, ["grant-run", "--repo", repo, "--text-file", config, "--key", "k"],
    { encoding: "utf8", env: { ...process.env, CHURN_WORKER: "1" } });
  assert.equal(worker.status, 1);
  assert.match(worker.stderr, /a worker may run no churn command/);
});
