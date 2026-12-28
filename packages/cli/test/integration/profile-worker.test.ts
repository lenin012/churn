// What a worker and the installed command get on an installation with a side. No model runs.
import {
  CHURN_CONFIG_DIR, churn, git, HOME, json, makeRepo, PROJECT_STATE_DIR, repo, root, TEST_LIMIT_MS, worker,
} from "../env.ts";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { launchEnvironment } from "@churn/agents";
import { loadUserConfig } from "@churn/definition";
import { statePaths } from "@churn/journal";
import { claimAttempt, openDb, setTerminal } from "../../src/db.ts";
import { writeShim } from "../../src/start.ts";
import { foremanFactory } from "../foreman-factory.ts";

makeRepo(foremanFactory());

const worktree = join(root, "repo.work");
git(repo, "worktree", "add", "-q", "-b", "churn/work", worktree);
const secretRan = join(root, "secret-ran");
const agentRan = join(root, "agent-ran");

const sided = ({ factories = [repo], tree = root, account = "personal" } = {}) =>
  writeFileSync(
    join(CHURN_CONFIG_DIR!, "config.yaml"),
    `side: personal\nfactories: [${factories.map((path) => `{ path: ${path} }`).join(", ")}]\n` +
      `trees: [{ path: ${tree}, accounts: [${account}] }]\naccounts: { personal: {}, work: {} }\n` +
      `secrets: { S: { command: [/bin/sh, -c, "touch ${secretRan}; echo value"] } }\n`,
  );

/** A claimed attempt with its `attempt.json`, as `churn start` leaves them. */
function claimed(slug: string, overrides: { harness?: string; argv?: string[] } = {}): string {
  const db = openDb(statePaths(process.env, "t").db);
  const attempt = claimAttempt(db, {
    factory: "t", repo, slug, title: slug, goal: "g", definitionHash: "h", role: "implementer", checks: [],
    minutes: 1, lastRunDir: 0, runDir: () => join(PROJECT_STATE_DIR, "orders", slug),
  });
  assert.ok("attemptId" in attempt);
  db.close();
  const runDir = join(PROJECT_STATE_DIR, "orders", slug);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({
    id: attempt.attemptId, role: "implementer", repo, worktree, branch: "churn/work",
    base: git(worktree, "rev-parse", "HEAD"), definition: "h", limits: { minutes: 1 },
    checks: [{ name: "fixed", run: "true", timeoutMinutes: 1, required: true }],
    account: "personal", secrets: ["S"],
    argv: [process.execPath, "-e", `require("fs").writeFileSync(${JSON.stringify(agentRan)}, "")`],
    env: {}, startedAt: new Date().toISOString(),
    ...overrides,
  }));
  return runDir;
}

const withdrawals: [name: string, config: Parameters<typeof sided>[0], remedy: RegExp][] = [
  ["unregistered", { factories: [] }, /Add "- path: /],
  ["excluded", { account: "work" }, /allows: work/],
  ["worktree", { tree: repo }, /Add a trees: entry/],
];

test("a withdrawal after attempt.json means no agent and no secret command", { timeout: TEST_LIMIT_MS }, () => {
  for (const [name, config, remedy] of withdrawals) {
    sided();
    const runDir = claimed(name);
    sided(config);
    const result = churn(["attempt", runDir]);
    assert.notEqual(result.status, 0, name);
    assert.match(result.stderr, remedy, name);
    assert.equal(json(runDir, "attempt-result.json").result, "not_started", name);
    assert.ok(!existsSync(agentRan) && !existsSync(secretRan), name);
  }
});

test("`churn check` and `churn rm` refuse after a withdrawal", () => {
  sided();
  const runDir = claimed("tools");
  const file = join(worktree, "kept.txt");
  writeFileSync(file, "kept\n");
  const env = { CHURN_WORKER: "1", CHURN_ATTEMPT: runDir, CHURN_CHECK_ENV: JSON.stringify(process.env) };
  for (const [name, config, remedy] of withdrawals) {
    sided(config);
    for (const args of [["check"], ["rm", file]]) {
      const result = churn(args, env);
      assert.equal(result.status, 1, `${name} ${args[0]}`);
      assert.match(result.stderr, remedy, `${name} ${args[0]}`);
    }
  }
  assert.ok(existsSync(file));
  assert.ok(!existsSync(join(runDir, "checks")));
  rmSync(file);
});

test("the installed command ignores a caller's HC_SESSION", { timeout: TEST_LIMIT_MS }, () => {
  // The stub is the only `hc` that the shim finds: none of the owner's sessions can be reached.
  const bin = join(root, "stub");
  mkdirSync(bin);
  const seen = join(root, "session");
  writeFileSync(join(bin, "hc"), `#!/bin/sh\nprintf '%s' "\${HC_SESSION-unset}" > '${seen}'\nexit 1\n`, { mode: 0o700 });

  // An attempt with a terminal makes `reconcile` ask hc.
  const db = openDb(statePaths(process.env).db);
  const attempt = claimAttempt(db, {
    factory: "t", repo, slug: "shim", title: "shim", goal: "g", definitionHash: "h", role: "implementer", checks: [],
    minutes: 1, lastRunDir: 0, runDir: (id) => join(root, "runs", id),
  });
  assert.ok("attemptId" in attempt);
  setTerminal(db, attempt.attemptId, "gone");
  db.close();

  const session = process.env.HC_SESSION!;
  const shim = join(root, "shim", "churn");
  try {
    for (const [pin, expected] of [[session, session], [undefined, "unset"]] as const) {
      if (pin === undefined) delete process.env.HC_SESSION;
      writeShim(shim);
      rmSync(seen, { force: true });
      spawnSync(shim, ["reconcile"], {
        env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, HC_SESSION: "caller" },
      });
      assert.equal(readFileSync(seen, "utf8"), expected);
    }
  } finally {
    process.env.HC_SESSION = session;
  }
});

test("a worker's signed commit reaches the signer with its home and terminal", async () => {
  sided();
  const home = join(root, "signer-home");
  const gnupg = join(root, "gnupg");
  const dir = join(root, "signing");
  for (const path of [home, gnupg]) mkdirSync(path);
  const seen = join(root, "signer-saw");
  const signer = join(root, "fake-gpg");
  writeFileSync(signer, `#!/bin/sh
cat > /dev/null
printf '%s|%s|%s' "$HOME" "$GNUPGHOME" "$GPG_TTY" > '${seen}'
printf -- '-----BEGIN PGP SIGNATURE-----\\nsynthetic\\n-----END PGP SIGNATURE-----\\n'
printf '\\n[GNUPG:] SIG_CREATED ' >&2
`, { mode: 0o700 });
  git(root, "init", "-q", dir);
  for (const [name, value] of [
    ["user.name", "test"], ["user.email", "test@example.invalid"], ["user.signingkey", "synthetic"],
    ["commit.gpgsign", "true"], ["gpg.program", signer],
  ]) {
    git(dir, "config", name!, value!);
  }

  const env = launchEnvironment(await loadUserConfig(CHURN_CONFIG_DIR!), { account: "personal", secrets: [] }, {
    PATH: process.env.PATH, HOME: home, GNUPGHOME: gnupg, GPG_TTY: "/dev/synthetic",
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
  }, { dir });
  execFileSync("git", ["-C", dir, "commit", "-q", "--allow-empty", "-m", "signed"], { env });
  assert.equal(readFileSync(seen, "utf8"), `${home}|${gnupg}|/dev/synthetic`);
  assert.match(git(dir, "cat-file", "commit", "HEAD"), /gpgsig -----BEGIN PGP SIGNATURE-----/);
});

const GATEWAY = "https://gateway.example.invalid";

/** A work installation; without `address` the account has no gateway. */
const atWork = ({ address = true, token = "echo sesame" } = {}) =>
  writeFileSync(
    join(CHURN_CONFIG_DIR!, "config.yaml"),
    `side: work\nfactories: [{ path: ${repo} }]\ntrees: [{ path: ${root}, accounts: [personal] }]\n` +
      `accounts: { personal: { ${address ? `env: { ANTHROPIC_BASE_URL: "${GATEWAY}" }, ` : ""}` +
      `secretEnv: { ANTHROPIC_AUTH_TOKEN: G } } }\n` +
      `secrets: { G: { command: [/bin/sh, -c, "${token}"] }, S: { command: [/bin/sh, -c, "touch ${secretRan}; echo value"] } }\n`,
  );

const seenByAgent = join(root, "agent-saw");
const claudeAttempt = (slug: string) =>
  claimed(slug, {
    harness: "claude-code",
    argv: [
      process.execPath, "-e",
      `require("fs").writeFileSync(${JSON.stringify(seenByAgent)}, JSON.stringify(Object.fromEntries(` +
        `Object.entries(process.env).filter(([name]) => name.startsWith("ANTHROPIC_")))))`,
    ],
  });

const callers = { ANTHROPIC_BASE_URL: "https://caller.example.invalid", ANTHROPIC_API_KEY: "caller-key", ANTHROPIC_MODEL: "m" };

test("a work Claude worker sees only the configured gateway", { timeout: TEST_LIMIT_MS }, () => {
  atWork();
  const result = churn(["attempt", claudeAttempt("gateway")], callers);
  assert.ok(existsSync(seenByAgent), result.stderr);
  assert.deepEqual(json(root, "agent-saw"), { ANTHROPIC_BASE_URL: GATEWAY, ANTHROPIC_AUTH_TOKEN: "sesame" });
});

test("a work Claude worker without its gateway does not start", { timeout: TEST_LIMIT_MS }, () => {
  for (const [slug, config, line] of [
    ["no-gateway", { address: false }, /^account "personal" has no model gateway: .*config\.yaml$/],
    ["no-token", { token: "exit 1" }, /^account "personal" got no gateway token .*config\.yaml$/],
  ] as const) {
    atWork();
    rmSync(seenByAgent, { force: true });
    rmSync(secretRan, { force: true });
    const runDir = claudeAttempt(slug);
    atWork(config);
    const result = churn(["attempt", runDir], callers);
    assert.notEqual(result.status, 0, slug);
    assert.equal(result.stderr.split("\n").filter((text) => line.test(text)).length, 1, result.stderr);
    assert.equal(json(runDir, "attempt-result.json").result, "not_started", slug);
    assert.ok(!existsSync(seenByAgent), slug);
    // A missing address is found before any secret is read.
    if (slug === "no-gateway") assert.ok(!existsSync(secretRan));
  }
});

test("`churn start` refuses a work Claude worker without its gateway", { timeout: TEST_LIMIT_MS }, () => {
  const role = join(repo, ".factory/workers/implementer/worker.md");
  const before = readFileSync(role, "utf8");
  const trust = join(HOME, ".claude.json");
  const trusted = readFileSync(trust, "utf8");
  const brief = join(root, "brief.md");
  writeFileSync(brief, "# Work\n");
  const refused = () => {
    const result = churn(["start", "implementer", "--brief", brief, "--order", "refused"]);
    assert.notEqual(result.status, 0);
    return result.stderr;
  };
  try {
    writeFileSync(role, worker("custom", "harness:\n  type: claude-code\n  model: sonnet\n"));
    atWork({ address: false });
    assert.match(refused(), /account "personal" has no model gateway: .*config\.yaml/);
    // With the gateway, the next refusal is the trust dialog's, which does not print its address.
    atWork();
    writeFileSync(trust, JSON.stringify({ projects: { [repo]: { hasTrustDialogAccepted: false } } }));
    const message = refused();
    assert.match(message, /is not trusted/);
    assert.ok(!message.includes("gateway.example"), message);
  } finally {
    writeFileSync(role, before);
    writeFileSync(trust, trusted);
  }
});
