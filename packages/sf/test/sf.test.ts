// The real hc, wt, and git, each in throwaway directories and a throwaway hc session.
// The stub agent stands in for a model.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { HcTerminal } from "@sf/contracts";
import { directorySource, loadDefinition } from "@sf/definition";
import { createHcDriver } from "@sf/hc";

const cli = fileURLToPath(new URL("../src/main.ts", import.meta.url));

// A short root, because hc's socket path has a length limit.
const root = realpathSync(mkdtempSync("/tmp/sfs-"));
// Nothing of the caller's hc terminal, factory directories, or worker mark may come along.
for (const name of Object.keys(process.env)) if (/^(HC_|SF_|XDG_)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  HOME: join(root, "h"),
  HC_SESSION: `sfs${randomBytes(3).toString("hex")}`,
  SF_STATE_DIR: join(root, "state"),
  SF_CONFIG_DIR: join(root, "config"),
  PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH}`,
});
const { HOME, SF_STATE_DIR, SF_CONFIG_DIR } = process.env as Record<string, string>;
const repo = join(root, "repo");
const hc = createHcDriver();

after(async () => {
  try {
    for (const { address, state } of await hc.list({}, { all: true })) {
      if (state === "live") await hc.kill(address);
      await hc.rm(address);
    }
    await hc.close();
  } finally {
    // HC_SESSION is the one made above, so this stops only the server this file started.
    execFileSync("hc", ["server", "stop"], { stdio: "ignore" });
    rmSync(root, { recursive: true, force: true });
  }
});

const factory = `schemaVersion: "0.2.0"
name: test
description: A factory for tests.
codeForges: [github]
repositories:
  - owner: example
    name: test
workerDefaults:
  harness:
    type: stub
    model: none
x-sf:
  id: t
  account: personal
  merge:
    target: main
blueprint:
  worker: foreman
  start:
    to: work
  stages:
    work:
      worker: implementer
      prompt: Do the work.
      to: end
`;

const worker = (workerRole: string, extra = "") => `---
description: The ${workerRole} of the test factory.
workerRole: ${workerRole}
${extra}---
Do what the brief says.
`;

const files: Record<string, string> = {
  ".factory/factory.yaml": factory,
  ".factory/workers/foreman/worker.md": worker("foreman"),
  ".factory/workers/implementer/worker.md": worker("implement"),
  ".factory/workers/quick/worker.md": worker("custom", "x-sf:\n  limits: { minutes: 0.03 }\n"),
  ".factory/workers/small/worker.md": worker("custom", "x-sf:\n  limits: { diffLines: 3 }\n"),
  ".factory/workers/claude/worker.md": worker("custom", "harness:\n  type: claude-code\n  model: sonnet\n"),
  "README.md": "one\ntwo\n",
  ".gitignore": "ignored\n",
};
for (const [name, text] of Object.entries(files)) {
  mkdirSync(dirname(join(repo, name)), { recursive: true });
  writeFileSync(join(repo, name), text);
}
mkdirSync(HOME!);
mkdirSync(SF_CONFIG_DIR!);
writeFileSync(join(HOME!, ".claude.json"), '{"projects":{}}');

const git = (dir: string, ...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
git(repo, "init", "-q", "-b", "main");
git(repo, "config", "user.name", "test");
git(repo, "config", "user.email", "test@example.invalid");
git(repo, "config", "commit.gpgsign", "false");
git(repo, "add", ".");
git(repo, "commit", "-q", "-m", "factory");

const configure = (extra = "") =>
  writeFileSync(join(SF_CONFIG_DIR!, "config.yaml"), `accounts:\n  personal: {}\n  work: {}\n${extra}`);
configure();

const sf = (args: string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [cli, ...args], { cwd: repo, env: { ...process.env, ...env }, encoding: "utf8" });

/** `sf start` on a brief that holds the stub's script. */
function start(role: string, order: string, script: string) {
  const brief = join(root, `${order}.md`);
  writeFileSync(brief, `# Work on ${order}\n\nstub:\n${script}\n`);
  return sf(["start", role, "--brief", brief, "--order", order]);
}

function started(role: string, order: string, script: string): { terminal: string; runDir: string } {
  const result = start(role, order, script);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

async function until<T>(found: () => T | Promise<T>, what: string): Promise<Exclude<NonNullable<T>, false>> {
  for (const deadline = Date.now() + 30_000; Date.now() < deadline; await sleep(50)) {
    const value = await found();
    if (value) return value as Exclude<NonNullable<T>, false>;
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function finished(address: string): Promise<HcTerminal> {
  return until(async () => {
    const terminal = await hc.get(address);
    return terminal?.state === "finished" && terminal;
  }, `${address} to finish`);
}

const json = (runDir: string, name: string) => JSON.parse(readFileSync(join(runDir, name), "utf8"));
/** The processes whose command line names the run directory: the wrapper and the stub agent. */
const processes = (runDir: string) => spawnSync("pgrep", ["-f", runDir], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);
const agentRunning = (runDir: string) => () => processes(runDir).length === 2;
const terminals = () => hc.list({}, { all: true });

test("start makes the worktree, the run directory, and one labelled terminal", async () => {
  const { terminal, runDir } = started("implementer", "first", "sleep 60");
  assert.equal(runDir, join(SF_STATE_DIR!, "orders/first/attempts/implementer-1"));
  const { labels, cwd, name } = (await hc.get(terminal))!;
  const record = json(runDir, "attempt.json");
  assert.equal(name, "first-implementer");
  assert.equal(cwd, record.worktree);
  assert.equal(git(record.worktree, "branch", "--show-current"), "sf/first");
  assert.ok(!Number.isNaN(Date.parse(labels["sf.started"]!)));
  assert.deepEqual(
    { ...labels, "sf.started": "" },
    {
      "sf.state": SF_STATE_DIR,
      "sf.factory": "t",
      "sf.repo": repo,
      "sf.order": "first",
      "sf.role": "implementer",
      "sf.attempt": "first/implementer/1",
      "sf.branch": "sf/first",
      "sf.title": "Work on first",
      "sf.started": "",
      "sf.minutes": "60",
      "sf.result": "running",
    },
  );
  const loaded = await loadDefinition(directorySource(repo));
  assert.ok(loaded.ok);
  assert.equal(record.definition, loaded.hash);
  assert.deepEqual(record.limits, { minutes: 60 });
  assert.equal(record.base, git(repo, "rev-parse", "main"));
  assert.match(readFileSync(join(runDir, "brief.md"), "utf8"), /`OUTCOME: done`/);

  await until(agentRunning(runDir), "the agent");
  const again = start("implementer", "first", "sleep 60");
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(JSON.parse(again.stdout), { terminal, runDir });
  assert.equal((await terminals()).length, 1);
  assert.deepEqual(readdirSync(dirname(runDir)), ["implementer-1"]);

  // Killing the terminal ends the agent too, although it has its own process group.
  await hc.kill(terminal);
  await until(() => processes(runDir).length === 0, "the agent to end");
});

for (const outcome of ["done", "failed", "needs_input"]) {
  test(`an agent that stops working after saying OUTCOME: ${outcome} is ended as reported`, async () => {
    const script = `status working\nsay All good.\\nOUTCOME: ${outcome}\nstatus done\nsleep 60`;
    const { terminal, runDir } = started("implementer", `stop-${outcome.replace("_", "-")}`, script);
    const done = await finished(terminal);
    assert.equal(done.exit_code, 0, await hc.read(terminal, 50));
    assert.equal(done.labels["sf.result"], "reported");
    const result = json(runDir, "attempt-result.json");
    assert.deepEqual(
      [result.result, result.outcome, result.summary, result.denied, result.signal, result.changedLines],
      ["reported", outcome, "All good.", [], "SIGTERM", 0],
    );
    assert.deepEqual(processes(runDir), []);
  });
}

test("an agent that stops with no OUTCOME line is ended at once as no_report", async () => {
  const { terminal, runDir } = started("implementer", "unsaid", "status working\nsay I stopped.\nstatus idle\nsleep 60");
  assert.equal((await finished(terminal)).labels["sf.result"], "no_report");
  const result = json(runDir, "attempt-result.json");
  assert.deepEqual([result.result, result.outcome, result.summary], ["no_report", undefined, "I stopped."]);
});

test("a permission prompt, or work taken up again, does not end the attempt", async () => {
  const script = [
    "status working",
    "status blocked",
    "sleep 6",
    "status done",
    "sleep 1",
    "status working",
    "sleep 6",
    "say Finished.\\nOUTCOME: done",
    "status done",
    "sleep 60",
  ].join("\n");
  const { terminal, runDir } = started("implementer", "resumed", script);
  assert.equal((await finished(terminal)).labels["sf.result"], "reported");
  assert.equal(json(runDir, "attempt-result.json").summary, "Finished.");
});

test("a refused tool call is listed, and the next attempt gets the next number", async () => {
  const first = started("implementer", "refused", "deny git push\nsay Could not push.\\nOUTCOME: failed");
  assert.equal((await finished(first.terminal)).labels["sf.result"], "reported");
  assert.deepEqual(json(first.runDir, "attempt-result.json").denied, [{ tool: "Bash", input: "git push" }]);

  const next = started("implementer", "refused", "say Again.\\nOUTCOME: done");
  assert.equal(next.runDir, join(dirname(first.runDir), "implementer-2"));
  assert.equal((await finished(next.terminal)).labels["sf.result"], "reported");
});

test("an agent that exits without a report ends as no_report", async () => {
  const { terminal, runDir } = started("implementer", "silent", "exit 3");
  const done = await finished(terminal);
  assert.equal(done.exit_code, 1);
  assert.equal(done.labels["sf.result"], "no_report");
  assert.equal(json(runDir, "attempt-result.json").exitCode, 3);
});

test("an agent that cannot be started ends as no_report", async () => {
  const { terminal, runDir } = started("implementer", "missing", "exit 0");
  await finished(terminal);
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ ...json(runDir, "attempt.json"), argv: ["no-such-program"] }));
  const result = sf(["attempt", runDir]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no-such-program/);
  assert.equal(json(runDir, "attempt-result.json").result, "no_report");
});

test("an agent past its minutes is ended", async () => {
  const { terminal, runDir } = started("quick", "slow", "sleep 60");
  assert.equal((await finished(terminal)).labels["sf.result"], "over_minutes");
  assert.equal(json(runDir, "attempt-result.json").signal, "SIGTERM");
  assert.deepEqual(processes(runDir), []);
});

test("committed, changed, and untracked lines count toward diffLines", async () => {
  // README.md: two lines replaced by one is 3; the untracked file is 1 more; ignored files are not counted.
  const over = started("small", "big", "write README.md changed\nwrite new.txt a\nwrite ignored a\nsay Big.\\nOUTCOME: done");
  assert.equal((await finished(over.terminal)).labels["sf.result"], "over_diff");
  assert.equal(json(over.runDir, "attempt-result.json").changedLines, 4);

  const within = started("small", "little", "write README.md changed\nsay Little.\\nOUTCOME: done");
  assert.equal((await finished(within.terminal)).labels["sf.result"], "reported");
  assert.equal(json(within.runDir, "attempt-result.json").changedLines, 3);
});

/** An ended attempt whose agent is then swapped for a script, to be run again in a terminal of its own. */
async function withAgent(order: string, source: string, limits = {}) {
  const { terminal, runDir } = started("implementer", order, "exit 0");
  await finished(terminal);
  const script = join(root, `${order}.mjs`);
  writeFileSync(script, source);
  const record = json(runDir, "attempt.json");
  writeFileSync(
    join(runDir, "attempt.json"),
    JSON.stringify({ ...record, limits: { ...record.limits, ...limits }, argv: [process.execPath, script, runDir] }),
  );
  const wrapped = await hc.run({
    name: order,
    cwd: record.worktree,
    labels: {},
    command: { argv: [join(SF_STATE_DIR!, "bin/sf"), "attempt", runDir] },
    env: {},
  });
  const screen = (text: string) => until(async () => (await hc.read(wrapped.address, 20)).includes(text), text);
  return { address: wrapped.address, runDir, screen };
}

test("the agent has the terminal: its status, input, and size changes reach it", async () => {
  const { address, screen } = await withAgent(
    "tty",
    `process.stdin.setRawMode(true);
process.stdin.on("data", (key) => console.log("got " + key));
process.stdout.on("resize", () => console.log("size " + process.stdout.columns + "x" + process.stdout.rows));
process.stdout.write("\\x1b]7501;state=working\\x1b\\\\ready " + process.stdin.isTTY + "\\n");
`,
  );
  await screen("ready true");
  await until(async () => (await hc.get(address))!.status?.state === "working", "the agent's status");
  await hc.keys(address, ["g"]);
  await screen("got g");

  // A viewer of another size: `hc attach` in a terminal that stty has made 101x31.
  const viewer = await hc.run({
    name: "viewer",
    cwd: root,
    labels: {},
    command: { line: `stty cols 101 rows 31; exec hc attach ${address}` },
    env: {},
  });
  await screen("size 101x31");
  await hc.kill(viewer.address);
  await hc.kill(address);
});

test("an agent that ignores SIGTERM is killed, with what it started", async () => {
  const { address, runDir } = await withAgent(
    "stubborn",
    `import { spawn } from "node:child_process";
process.on("SIGTERM", () => {});
spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)", process.argv[2]], { stdio: "ignore" });
setInterval(() => {}, 1000);
`,
    { minutes: 0.03 },
  );
  assert.equal((await finished(address)).labels["sf.result"], "over_minutes");
  const result = json(runDir, "attempt-result.json");
  assert.deepEqual([result.result, result.signal], ["over_minutes", "SIGKILL"]);
  await until(() => processes(runDir).length === 0, "the agent and its child to end");
});

test("an unknown role, a forbidden account, and an untrusted checkout start nothing", async () => {
  const before = (await terminals()).length;
  const fails = (result: ReturnType<typeof sf>, message: RegExp) => {
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
  };
  fails(start("nobody", "no", "exit 0"), /unknown role "nobody"; the roles are: .*implementer/);
  fails(start("claude", "no", "exit 0"), /is not trusted/);
  configure(`trees:\n  - path: ${repo}\n    accounts: [work]\n`);
  fails(start("implementer", "no", "exit 0"), /account "personal" may not run in/);
  configure();
  assert.equal((await terminals()).length, before);
  assert.equal(git(repo, "branch", "--list", "sf/no"), "");
  assert.ok(!existsSync(join(SF_STATE_DIR!, "orders/no")));
});

test("a worker may run no sf command", async () => {
  const before = (await terminals()).length;
  const brief = join(root, "worker.md");
  for (const args of [["start", "implementer", "--brief", brief, "--order", "worker"], ["attempt", join(root, "nowhere")], ["report", "a/b/1", "done"]]) {
    const result = sf(args, { SF_WORKER: "1" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /a worker may not run sf/);
  }
  assert.equal((await terminals()).length, before);
});
