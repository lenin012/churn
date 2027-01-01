// `churn worker-harness`: what it prints, what it keeps, and every reason it refuses a switch.
import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, cli, git, makeRepo, PROJECT_STATE_DIR, repo, root, worker,
} from "../env.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { installFakeCodex } from "../fake-codex.ts";

const alternate = (model: string) => `  alternateHarness: { type: codex, model: ${model}, effort: high }\n`;
const role = (kind: string, keys: string) => worker(kind, keys && `x-churn:\n${keys}`);

const files: Record<string, string> = {
  ".factory/factory.yaml": `schemaVersion: "0.2.0"
name: test
description: A factory for tests.
codeForges: [github]
repositories:
  - owner: example
    name: test
workerDefaults:
  harness:
    type: claude-code
    model: sonnet
x-churn:
  id: t
  account: personal
  merge:
    target: main
blueprint:
  worker: foreman
  start:
    to: plan
  stages:
    plan:
      worker: planner
      prompt: Plan.
      to: work
    work:
      worker: implementer
      prompt: Do the work.
      to: end
`,
  ".factory/workers/foreman/worker.md": worker("foreman", "harness:\n  type: pi\n  model: fake/fake\n"),
  ".factory/workers/planner/worker.md": role("spec", alternate("gpt-6.2-sol")),
  ".factory/workers/implementer/worker.md": role("implement", alternate("gpt-6.1-terra")),
};

makeRepo(files);
installFakeCodex();

const config = join(CHURN_CONFIG_DIR!, "config.yaml");
const db = join(PROJECT_STATE_DIR, "churn.sqlite");

function rows() {
  const open = new DatabaseSync(db, { readOnly: true });
  try {
    return open.prepare("SELECT repo, harness, changed_at FROM worker_harness ORDER BY repo").all().map((row) => ({ ...row }));
  } finally {
    open.close();
  }
}

function status(args: string[] = []) {
  const result = churn(["worker-harness", ...args]);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function refused(args: string[], message: RegExp, env: Record<string, string> = {}) {
  const before = rows();
  const result = churn(["worker-harness", ...args], env);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, message);
  assert.deepEqual(rows(), before);
}

const claude = { type: "claude-code", model: "sonnet" };
const codex = {
  planner: { type: "codex", model: "gpt-6.2-sol", effort: "high" },
  implementer: { type: "codex", model: "gpt-6.1-terra", effort: "high" },
};

test("the status before any switch creates no state", () => {
  assert.deepEqual(status(), {
    repo, harness: null, changedAt: null, roles: { planner: claude, implementer: claude },
  });
  assert.equal(existsSync(db), false);
  assert.equal(existsSync(join(CHURN_STATE_DIR!, "churn.sqlite")), false);
});

test("the choice and its time are kept, and the same choice again keeps the time", () => {
  const chosen = status(["codex"]);
  assert.equal(chosen.harness, "codex");
  assert.deepEqual(chosen.roles, codex);
  // Each call is its own process.
  assert.deepEqual(status(), chosen);
  assert.deepEqual(status(["codex"]), chosen);
  const back = status(["claude-code"]);
  assert.equal(back.harness, "claude-code");
  assert.notEqual(back.changedAt, chosen.changedAt);
  assert.deepEqual(back.roles, { planner: claude, implementer: claude });
});

test("a switch leaves the choice of another repository alone", () => {
  const other = join(root, "other");
  cpSync(join(repo, ".factory"), join(other, ".factory"), { recursive: true });
  git(other, "init", "-q", "-b", "main");
  git(other, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
    "commit", "-q", "--allow-empty", "-m", "factory");
  const result = spawnSync(process.execPath, [cli, "worker-harness", "codex"], { cwd: other, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const kept = rows().find((row) => row.repo === other);
  status(["codex"]);
  status(["claude-code"]);
  assert.deepEqual(rows().find((row) => row.repo === other), kept);
  assert.equal(kept!.harness, "codex");
});

test("a work installation and every mark of the factory are refused", () => {
  const before = readFileSync(config, "utf8");
  writeFileSync(config, `side: work\n${before}`);
  refused(["codex"], /work installation/);
  refused(["claude-code"], /work installation/);
  writeFileSync(config, before);
  for (const mark of [
    "CHURN_CHECK", "CHURN_DRIVER", "CHURN_CONSOLE", "CHURN_FOREMAN", "CHURN_CURATOR", "CHURN_LEAD", "CHURN_AUTO_WAKE",
    "CHURN_ATTEMPT",
  ]) {
    refused(["codex"], new RegExp(`${mark} is set`), { [mark]: "1" });
  }
  // The guard of every worker command comes first.
  refused(["codex"], /a worker may run no churn command/, { CHURN_WORKER: "1" });
  for (const args of [["stub"], ["codex", "claude-code"], ["codex", "--repo", repo], ["--json"]]) {
    refused(args, /usage:|Unknown option/);
  }
});

test("a switch to codex names every role that cannot run there", () => {
  const planner = join(repo, ".factory/workers/planner/worker.md");
  const implementer = join(repo, ".factory/workers/implementer/worker.md");
  writeFileSync(planner, role("spec", ""));
  writeFileSync(implementer, role("implement", ""));
  refused(["codex"], /implementer: it declares no alternateHarness\n {2}planner: it declares no alternateHarness/);
  writeFileSync(planner, files[".factory/workers/planner/worker.md"]!);
  writeFileSync(
    implementer,
    role("implement", `${alternate("gpt-6.1-terra")}  permissions:\n    allow: [Read, "Bash(ls *)"]\n`),
  );
  refused(["codex"], /implementer: Codex cannot enforce its rules Read\n/);
  // Switching back asks nothing of the roles.
  assert.equal(status(["claude-code"]).harness, "claude-code");
});

test("a switch to codex is refused without a Codex home or a switchable role", () => {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
  const before = readFileSync(config, "utf8");
  writeFileSync(config, `accounts:\n  personal: { env: { CODEX_HOME: ${join(root, "gone")} } }\n`);
  refused(["codex"], /the Codex home is not an existing folder/);
  writeFileSync(config, before);
  writeFileSync(join(repo, ".factory/workers/planner/worker.md"), role("custom", ""));
  writeFileSync(join(repo, ".factory/workers/implementer/worker.md"), role("custom", ""));
  refused(["codex"], /no role that can be switched to Codex/);
});
