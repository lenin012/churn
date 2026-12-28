import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { UserConfig } from "@churn/contracts";
import { readClaudeUsage } from "../../src/index.ts";

const limit = (kind: string, percent: unknown = 17, extra: object = {}) => ({ kind, percent, resets_at: "2027-01-01T14:00:00+00:00", ...extra });
const scoped = (name: unknown, percent = 30) => limit("weekly_scoped", percent, { scope: { model: { display_name: name } } });
const report = (limits: unknown) => ({ type: "assistant", usage_report: { rate_limits: { limits } } });
const success = { type: "result", subtype: "success", is_error: false };
const lines = (...events: object[]) => events.map((event) => JSON.stringify(event)).join("\n") + "\n";

/** A repository, and a stand-in `claude` on PATH that records its launch and then runs `body`. */
function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-usage-")));
  const repo = join(root, "repo");
  const denied = join(root, "denied");
  mkdirSync(repo);
  mkdirSync(denied);
  const config: UserConfig = {
    factories: [],
    accounts: {
      personal: { env: { CLAUDE_CONFIG_DIR: "/cfg" }, secretEnv: { ANTHROPIC_AUTH_TOKEN: "token" } },
      work: { env: {}, secretEnv: {} },
      broken: { env: {}, secretEnv: { ANTHROPIC_AUTH_TOKEN: "gone" } },
    },
    // The caller's own directory refuses `personal`: only the repository decides.
    trees: [
      { path: denied, accounts: ["work"] },
      { path: process.cwd(), accounts: ["work"] },
    ],
    secrets: {
      token: { command: ["/bin/sh", "-c", `touch '${root}/secret-read'; echo tok`] },
      gone: { env: "CHURN_UNSET" },
    },
    maxWorkers: 3,
    allowance: { claude: { slowPercent: 80, holdPercent: 95 } },
  };
  const env = { PATH: `${root}:/usr/bin:/bin`, ANTHROPIC_API_KEY: "old-key", ANTHROPIC_BASE_URL: "x", CLAUDECODE: "1", CLAUDE_CODE_X: "y", KEPT: "yes" };
  const standIn = (body: string) => {
    const fake = join(root, "claude");
    writeFileSync(
      fake,
      `#!${process.execPath}\nrequire("fs").writeFileSync(${JSON.stringify(join(root, "started"))}, JSON.stringify({ env: process.env, argv: process.argv.slice(2), cwd: process.cwd() }));\n${body}\n`,
    );
    chmodSync(fake, 0o755);
  };
  const prints = (output: string, code = 0) => standIn(`process.stdout.write(${JSON.stringify(output)}); process.exitCode = ${code};`);
  const read = (account = "personal", dir = repo, limitMs?: number) => readClaudeUsage(config, account, dir, env, limitMs);
  const started = () => (existsSync(join(root, "started")) ? JSON.parse(readFileSync(join(root, "started"), "utf8")) : undefined);
  return { root, repo, denied, config, standIn, prints, read, started };
}

test("a work installation reads no secret and starts nothing", async () => {
  const { root, config, prints, read, started } = setup();
  config.side = "work";
  config.trees = [{ path: root, accounts: ["personal"] }];
  prints(lines(report([limit("session")]), success));
  assert.equal(await read(), undefined);
  assert.equal(started(), undefined);
  assert.equal(existsSync(join(root, "secret-read")), false);
});

test("reads the windows in the repository, on the account's login, keeping only known fields", async () => {
  const { repo, prints, read, started } = setup();
  prints(
    lines(
      { type: "system", subtype: "init" },
      {
        ...report([
          limit("session", 17, { resets_at: "2026-12-26T19:10:00-05:00", severity: "normal", accountId: "secret-id" }),
          limit("weekly_all", 0, { resets_at: null, scope: { model: { display_name: "Ignored" } } }),
          scoped("Fable", 101.5),
          limit("weekly_scoped", 9),
          limit("monthly", "junk"),
        ]),
        accountId: "secret-id",
        message: { content: [{ type: "text", text: "raw text" }] },
      },
      success,
    ),
  );
  assert.deepEqual(await read(), [
    { window: "session", model: null, usedPercent: 17, resetsAt: "2026-12-27T00:10:00.000Z" },
    { window: "weekly_all", model: null, usedPercent: 0, resetsAt: null },
    { window: "weekly_scoped", model: "Fable", usedPercent: 101.5, resetsAt: "2027-01-01T14:00:00.000Z" },
  ]);

  const { env, argv, cwd } = started();
  assert.equal(cwd, repo);
  assert.deepEqual(argv, [
    "-p", "/usage", "--model", "haiku", "--output-format", "stream-json", "--verbose", "--safe-mode",
    "--setting-sources", "", "--strict-mcp-config", "--tools", "", "--no-session-persistence",
  ]);
  const ours = Object.fromEntries(Object.entries(env).filter(([name]) => /^(ANTHROPIC_|CLAUDE|KEPT|CHURN_WORKER)/.test(name)));
  assert.deepEqual(ours, { CLAUDE_CONFIG_DIR: "/cfg", ANTHROPIC_AUTH_TOKEN: "tok", KEPT: "yes", CHURN_WORKER: "1" });
});

test("reads no secret and starts nothing for an account that may not run in the repository", async () => {
  const { root, denied, prints, read, started } = setup();
  prints(lines(report([limit("session")]), success));
  await assert.rejects(read("personal", denied), /may not run in/);
  await assert.rejects(read("nobody"), /is not in the user config/);
  assert.equal(started(), undefined);
  assert.equal(existsSync(join(root, "secret-read")), false);
});

test("has no reading from a failed or malformed report", async () => {
  const { prints, read } = setup();
  const good = report([limit("session")]);
  const bad: Record<string, string> = {
    "malformed JSON": `${lines(good, success)}{oops\n`,
    "no report": lines({ type: "assistant" }, success),
    "no limits": lines(report([]), success),
    "only unknown kinds": lines(report([limit("monthly")]), success),
    "no result": lines(good),
    "error result": lines(good, { ...success, is_error: true }),
    "negative percentage": lines(report([limit("session", -1)]), success),
    "text percentage": lines(report([limit("session", "17")]), success),
    "bad date": lines(report([limit("session", 17, { resets_at: "soon" })]), success),
    "no date": lines(report([limit("session", 17, { resets_at: undefined })]), success),
    "bad model": lines(report([scoped("a/b")]), success),
    duplicate: lines(report([scoped("Fable"), scoped("Fable")]), success),
    "oversized output": lines(good, success, { type: "system", text: "x".repeat(1024 * 1024) }),
  };
  for (const [name, output] of Object.entries(bad)) {
    prints(output);
    assert.equal(await read(), undefined, name);
  }
  prints(lines(good, success), 1);
  assert.equal(await read(), undefined, "nonzero exit");
});

test("has no reading when the CLI does not end in time or a secret is missing", async () => {
  const { standIn, read, started } = setup();
  standIn("setTimeout(() => {}, 20_000);");
  assert.equal(await read("broken"), undefined);
  assert.equal(started(), undefined);
  const before = performance.now();
  assert.equal(await read("personal", undefined, 1_000), undefined);
  assert.ok(performance.now() - before < 10_000);
});
