// `churn console` in an hc terminal. A stand-in takes the place of pi, and records what it was started with.
import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, cli, finished, git, hc, HOME, makeRepo, repo, root, TEST_LIMIT_MS,
} from "./env.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync,
  symlinkSync, writeFileSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import type { Role } from "@churn/contracts";
import { type Binding, fingerprint } from "../assets/owner-console/binding.ts";
import type { ForemanContext } from "../src/foreman.ts";
import { assertGuardBuilt, assertOwnSessions, consoleFolder } from "../src/owner-console-launch.ts";
import { piArgs } from "../src/pi.ts";
import { foremanFactory, foremanWorker } from "./foreman-factory.ts";

const codex = "openai-codex/gpt-test";
const factory = (account = "personal") => {
  const files = foremanFactory();
  return {
    ...files,
    ".factory/factory.yaml": files[".factory/factory.yaml"]!.replace("account: personal", `account: ${account}`),
    ".factory/workers/foreman/worker.md": foremanWorker.replace("fake/fake", codex),
  };
};
makeRepo(factory());

function project(path: string, account = "personal") {
  for (const [name, text] of Object.entries(factory(account))) {
    mkdirSync(join(path, name, ".."), { recursive: true });
    writeFileSync(join(path, name), text);
  }
  git(path, "init", "-q", "-b", "main");
  git(path, "add", ".");
  git(path, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "f");
  return path;
}

const same = project(join(root, "other", "repo"));
const gatewayed = project(join(root, "gatewayed"), "work");
const nested = join(repo, "src", "deep");
mkdirSync(nested, { recursive: true });
const link = join(root, "link");
symlinkSync(repo, link);

const signIn = join(root, "sign-in");
const GATEWAY = "https://gateway.example.invalid/anthropic";
const workDir = join(root, "work-pi");
mkdirSync(signIn);
mkdirSync(workDir);
const AUTH = '{"synthetic":true}';
const MODELS = JSON.stringify({ providers: { anthropic: { baseUrl: GATEWAY } } });
writeFileSync(join(signIn, "auth.json"), AUTH);
writeFileSync(join(workDir, "auth.json"), AUTH);
writeFileSync(join(workDir, "models.json"), MODELS);
writeFileSync(join(workDir, "settings.json"), "{}");

function configure(side: "personal" | "work" | undefined, factories = [repo, same, gatewayed].map((path) => ({ path }))) {
  writeFileSync(join(CHURN_CONFIG_DIR!, "config.yaml"), JSON.stringify({
    ...(side && { side }),
    factories,
    trees: [{ path: root, accounts: ["personal", "work"] }],
    accounts: {
      personal: { piSignInDir: signIn },
      work: {
        piSignInDir: workDir,
        piModels: { default: "anthropic/claude-test" },
        env: { ANTHROPIC_BASE_URL: GATEWAY },
        secretEnv: { ANTHROPIC_AUTH_TOKEN: "tok" },
      },
    },
    secrets: { tok: { command: ["/bin/echo", "sesame"] } },
  }));
}

const seenFile = join(root, "seen.json");
const standIn = join(root, "pi");
writeFileSync(standIn, `#!${process.execPath}
require("fs").writeFileSync(${JSON.stringify(seenFile)},
  JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), env: process.env }));
`);
chmodSync(standIn, 0o755);

const environment = {
  HOME: HOME!,
  PATH: process.env.PATH!,
  CHURN_STATE_DIR: CHURN_STATE_DIR!,
  CHURN_CONFIG_DIR: CHURN_CONFIG_DIR!,
  HC_SESSION: process.env.HC_SESSION!,
  CHURN_PI: standIn,
  TERM: "xterm-256color",
  LC_ALL: "C",
  ANTHROPIC_API_KEY: "stray",
  ANTHROPIC_AUTH_TOKEN: "stray",
  OPENAI_API_KEY: "stray",
  GH_TOKEN: "stray",
};

let launches = 0;

/** Runs `churn console` to the end in a terminal, and returns what the stand-in saw. */
async function open(cwd: string, ...args: string[]) {
  rmSync(seenFile, { force: true });
  const { address } = await hc.run({
    name: `console${++launches}`,
    cwd,
    labels: {},
    command: { argv: [process.execPath, cli, "console", ...args] },
    env: environment,
  });
  const terminal = await finished(address);
  assert.equal(terminal.exit_code, 0, await hc.read(address, 50));
  const seen = JSON.parse(readFileSync(seenFile, "utf8")) as { args: string[]; cwd: string; env: Record<string, string> };
  const value = (flag: string): string => seen.args[seen.args.indexOf(flag) + 1]!;
  return {
    ...seen,
    binding: JSON.parse(seen.env.CHURN_CONSOLE!) as Binding,
    agent: value("--agent-dir"),
    sessions: value("--session-dir"),
    extension: value("-e"),
    value,
  };
}

const console_ = (cwd: string, ...args: string[]) =>
  spawnSync(process.execPath, [cli, "console", ...args], { cwd, env: { ...process.env }, encoding: "utf8" });

function refused(cwd: string, diagnostic: RegExp, ...args: string[]) {
  const result = console_(cwd, ...args);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, diagnostic);
  assert.doesNotMatch(result.stderr, /sesame/);
}

test("a console runs in the main checkout, with the account's sign-in and nothing else", { timeout: TEST_LIMIT_MS }, async () => {
  configure("personal");
  const seen = await open(repo);
  const folder = consoleFolder(CHURN_STATE_DIR!, repo);
  assert.equal(seen.cwd, repo);
  assert.deepEqual(seen.args, [
    "--no-extensions", "-e", seen.extension,
    "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-approve", "--offline",
    "--agent-dir", seen.agent, "--session-dir", join(folder, "sessions"),
    "--model", codex,
  ]);
  assert.ok(seen.extension.startsWith(join(folder, "snapshot")));
  assert.ok(seen.agent.startsWith(folder));
  assert.equal(readlinkSync(join(seen.agent, "auth.json")), join(signIn, "auth.json"));
  assert.equal(JSON.parse(readFileSync(join(seen.agent, "settings.json"), "utf8")).cacheWarming, "off");
  assert.deepEqual(seen.binding.route, { kind: "personal", model: codex });
  assert.deepEqual([seen.binding.repo, seen.binding.side, seen.binding.factory], [repo, "personal", "t"]);
  for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "GH_TOKEN", "CHURN_PI"]) {
    assert.equal(seen.env[name], undefined, name);
  }
  assert.deepEqual([seen.env.TERM, seen.env.LC_ALL], ["xterm-256color", "C"]);
  assert.equal(readFileSync(join(signIn, "auth.json"), "utf8"), AUTH);
});

test("nested folders and symlinks share a console, and two checkouts of one name do not", { timeout: TEST_LIMIT_MS }, async () => {
  configure("personal");
  const [plain, deep, linked, second] = [await open(repo), await open(nested), await open(link), await open(same)];
  assert.equal(deep.sessions, plain.sessions);
  assert.equal(linked.sessions, plain.sessions);
  assert.notEqual(second.sessions, plain.sessions);
  assert.notEqual(second.agent, plain.agent);
  assert.equal(readlinkSync(join(second.agent, "auth.json")), readlinkSync(join(plain.agent, "auth.json")));
});

test("a work console has the gateway's token and models, and no sign-in", { timeout: TEST_LIMIT_MS }, async () => {
  configure("work");
  const seen = await open(gatewayed);
  assert.equal(seen.env.ANTHROPIC_AUTH_TOKEN, "sesame");
  assert.equal(seen.env.ANTHROPIC_API_KEY, undefined);
  assert.equal(seen.value("--model"), "anthropic/claude-test");
  assert.deepEqual(seen.binding.route, {
    kind: "work", model: "anthropic/claude-test", models: ["anthropic/claude-test"], baseUrl: GATEWAY,
  });
  assert.ok(!seen.env.CHURN_CONSOLE!.includes("sesame"));
  assert.ok(!existsSync(join(seen.agent, "auth.json")));
  assert.equal(readFileSync(join(seen.agent, "models.json"), "utf8"), MODELS);
  assert.deepEqual(readdirSync(workDir).sort(), ["auth.json", "models.json", "settings.json"]);
  assert.equal(readFileSync(join(workDir, "settings.json"), "utf8"), "{}");
});

test("without a side, or without a sign-in, the console opens with no model", { timeout: TEST_LIMIT_MS }, async () => {
  configure(undefined);
  const unsided = await open(repo);
  assert.equal(unsided.binding.route.kind, "none");
  assert.ok(!unsided.args.includes("--model"));
  assert.ok(!existsSync(join(unsided.agent, "auth.json")));

  configure("personal");
  rmSync(join(signIn, "auth.json"));
  const signedOut = await open(repo);
  writeFileSync(join(signIn, "auth.json"), AUTH);
  assert.ok(signedOut.binding.route.kind === "none" && signedOut.binding.route.reason.includes("/login"));
});

test("a changed churn on PATH or a changed shim changes the fingerprint", { timeout: TEST_LIMIT_MS }, async () => {
  configure("personal");
  const { binding, env } = await open(repo);
  assert.equal(fingerprint(binding, env.PATH), binding.fingerprint);
  const elsewhere = mkdtempSync(join(root, "bin-"));
  writeFileSync(join(elsewhere, "churn"), "#!/bin/sh\n");
  chmodSync(join(elsewhere, "churn"), 0o755);
  assert.notEqual(fingerprint(binding, `${elsewhere}${delimiter}${env.PATH}`), binding.fingerprint);
  appendFileSync(binding.churn, "# changed\n");
  assert.notEqual(fingerprint(binding, env.PATH), binding.fingerprint);
});

test("--continue takes only sessions of this checkout", { timeout: TEST_LIMIT_MS }, async () => {
  configure("personal");
  const { sessions } = await open(repo);
  const session = (cwd: string) => `${JSON.stringify({ type: "session", id: "s", cwd })}\n`;
  writeFileSync(join(sessions, "own.jsonl"), session(repo));
  assert.equal((await open(repo, "--continue")).args.at(-1), "--continue");
  for (const text of [session(same), "not json\n", ""]) {
    writeFileSync(join(sessions, "foreign.jsonl"), text);
    assert.throws(() => assertOwnSessions(sessions, repo), /is not a session of/);
  }
  rmSync(sessions, { recursive: true });
});

test("what is not a registered main checkout is refused, and so are a pipe and other words", () => {
  configure("personal");
  refused(repo, /needs a terminal/);
  for (const word of ["start", "stop", "status"]) refused(repo, new RegExp(`\\./${word}`), word);
  refused(repo, /^usage:/, repo, "more");
  refused(repo, /^usage:/, "--json");

  const linked = join(root, "linked");
  git(repo, "worktree", "add", "-q", linked);
  refused(linked, new RegExp(`main checkout: run it in ${repo}`));

  configure("personal", [{ path: join(root, "moved-away") }]);
  refused(repo, /is not registered/);
  configure(undefined, []);
  refused(repo, /is not registered/);
  const home = { path: same, commit: git(same, "rev-parse", "HEAD") };
  configure("personal", [{ path: repo, home }, { path: repo }] as { path: string }[]);
  refused(repo, /Two entries/);
});

test("without the request guard, no console starts", () => {
  const assets = mkdtempSync(join(root, "assets-"));
  assert.throws(() => assertGuardBuilt(assets), /no request guard/);
  writeFileSync(join(assets, "attach.ts"), "");
  assertGuardBuilt(assets);
});

test("a role's arguments are what they were", () => {
  const role = { instructions: "i", harness: { type: "pi", model: "a/b" } } as Role;
  const args = piArgs(role, { slug: "s", merge: false } as ForemanContext, "/sessions", "/agent", "p");
  assert.deepEqual(args.filter((arg) => !arg.endsWith("foreman.ts")), [
    "--mode", "json", "-p", "--no-extensions", "-e", "--no-builtin-tools", "--tools", "add_task,start_attempt,block",
    "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files", "--no-approve", "--offline",
    "--system-prompt", "i", "--append-system-prompt", "", "--model", "a/b",
    "--agent-dir", "/agent", "--session-dir", "/sessions", "--session-id", "s", "p",
  ]);
});
