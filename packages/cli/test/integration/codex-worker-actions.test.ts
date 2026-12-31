// What the runtime does outside a Codex worker's sandbox (ADR 0120), with a fake `codex` for a model.
import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, HOME, json, makeRepo, PROJECT_STATE_DIR, repo, root, TEST_LIMIT_MS, until, worker,
} from "../env.ts";
import { codexHome, codexLaunch, codexWrapper, fake, installFakeCodex } from "../fake-codex.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";

const files = foremanFactory();
files[".factory/workers/sol/worker.md"] = worker("spec", "harness:\n  type: codex\n  model: gpt-6.2-sol\n");
files[".factory/workers/plain/worker.md"] = worker("custom", "harness:\n  type: claude-code\n  model: sonnet\n");
makeRepo(files);
writeFileSync(join(HOME!, ".claude.json"), JSON.stringify({ projects: { [repo]: { hasTrustDialogAccepted: true } } }));
await fakeModel(CHURN_STATE_DIR!, HOME!);
installFakeCodex();
writeFileSync(
  join(CHURN_CONFIG_DIR!, "config.yaml"),
  `accounts:
  personal: { env: { CODEX_HOME: ${codexHome} }, secretEnv: { ACCOUNT_KEY: key } }
  work: {}
secrets:
  key: { env: KEY_SOURCE }
`,
);
process.env.KEY_SOURCE = "kept-from-setup";
// As if the wrapper's terminal had it too.
process.env.ACCOUNT_KEY = "kept-from-setup";
const options = { timeout: TEST_LIMIT_MS };

function rowOf(slug: string): any {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { timeout: 5_000 });
  try {
    return { ...db.prepare("SELECT * FROM attempts WHERE order_id = ?").get(`t/${slug}`) };
  } finally {
    db.close();
  }
}

/** Launches a `sol` attempt whose runner has these setup commands, and starts its wrapper. */
async function setUp(t: TestContext, slug: string, setupCommands: string[], minutes = 10) {
  const { runDir } = await codexLaunch("sol", slug, {
    change: (factory) => {
      const role = factory.definition.roles.sol!;
      role.setupCommands = setupCommands;
      role.limits = { minutes };
    },
  });
  rmSync(fake("files.json"), { force: true });
  const record = json(runDir, "attempt.json");
  return { runDir, record, inWorktree: (name: string) => join(record.worktree, name), wrapper: codexWrapper(t, runDir) };
}

/** Lets the agent finish. */
async function finish(wrapper: ReturnType<typeof codexWrapper>) {
  await until(() => wrapper.stdout().includes("thread.started"), "the announcement");
  writeFileSync(fake("go"), "");
  await wrapper.closed;
}

test("setup runs in the worktree before Codex starts, with no login, secret or network for it", options, async (t) => {
  const run = await setUp(t, "ready", ["pwd > where.txt", "env > env.txt"]);
  await finish(run.wrapper);

  assert.equal(rowOf("ready").result, "reported", run.wrapper.stderr());
  const seen: string[] = JSON.parse(readFileSync(fake("files.json"), "utf8"));
  assert.ok(seen.includes("where.txt") && seen.includes("env.txt"), seen.join(" "));
  assert.equal(readFileSync(run.inWorktree("where.txt"), "utf8").trim(), run.record.worktree);
  const env = readFileSync(run.inWorktree("env.txt"), "utf8");
  assert.match(env, /^CHURN_CHECK=1$/m);
  assert.doesNotMatch(env, /ACCOUNT_KEY|KEY_SOURCE|kept-from-setup|CODEX_HOME|CHURN_ATTEMPT|CHURN_WORKER/);
  assert.ok(existsSync(join(run.runDir, "setup/1.log")) && existsSync(join(run.runDir, "setup/2.log")));
  const settings = run.record.argv.filter((arg: string) => !arg.startsWith("developer_instructions="));
  assert.ok(!settings.some((arg: string) => /network/i.test(arg)));
});

test("only a Codex role with setup commands has them in its record", options, async () => {
  const change = (factory: { definition: { roles: Record<string, { setupCommands: string[] }> } }) => {
    factory.definition.roles.plain!.setupCommands = ["true"];
  };
  const claude = await codexLaunch("plain", "claude-setup", { change });
  assert.equal("setup" in json(claude.runDir, "attempt.json"), false);
  const none = await codexLaunch("sol", "no-setup");
  assert.equal("setup" in json(none.runDir, "attempt.json"), false);
});

test("a failed setup command starts neither the next one nor Codex", options, async (t) => {
  const run = await setUp(t, "failed", ["exit 3", "touch second"]);
  await run.wrapper.closed;

  const row = rowOf("failed");
  assert.equal(row.result, "not_started", run.wrapper.stderr());
  const log = join(run.runDir, "setup/1.log");
  assert.equal(row.summary, `the agent could not be started: setup command 1 of 2 failed; its log is ${log}`);
  assert.equal(existsSync(run.inWorktree("second")), false);
  assert.equal(existsSync(fake("files.json")), false);
});

test("a setup that outlasts the attempt's minutes is ended", options, async (t) => {
  const run = await setUp(t, "slow", ["echo $$ > group; sleep 120", "touch second"], 0.05);
  await run.wrapper.closed;

  const row = rowOf("slow");
  assert.equal(row.result, "not_started", run.wrapper.stderr());
  assert.match(row.summary, /within 0\.05 minutes/);
  const group = Number(readFileSync(run.inWorktree("group"), "utf8"));
  // Recorded, so that an owner's stop finds it.
  assert.equal(row.group_pid, group);
  assert.throws(() => process.kill(-group, 0), { code: "ESRCH" });
  assert.equal(existsSync(run.inWorktree("second")), false);
  assert.equal(existsSync(fake("files.json")), false);
});

for (const [signal, slug, reason] of [
  ["SIGTERM", "closed", /the terminal was closed/],
  ["SIGINT", "interrupted", /setup command 1 of 1 failed/],
] as const) {
  test(`${signal} during setup ends the command and not the wrapper`, options, async (t) => {
    const run = await setUp(t, slug, ["touch begun; sleep 120"]);
    await until(() => existsSync(run.inWorktree("begun")), "the setup command");
    run.wrapper.child.kill(signal);
    await run.wrapper.closed;

    const row = rowOf(slug);
    assert.equal(row.result, "not_started", run.wrapper.stderr());
    assert.match(row.summary, reason);
    assert.equal(existsSync(fake("files.json")), false);
  });
}
