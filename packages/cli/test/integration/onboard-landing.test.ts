// The home that `churn onboard` makes serves an ordinary order up to its landing: the real hc, wt and pi against a fake
// model, and stub workers. The starter's workers are Claude Code, so the test swaps in the test factory and approves it.
import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, git, HOME, makeRepo, PROJECT_STATE_DIR, repo, root, TEST_LIMIT_MS, until,
} from "../env.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { directorySource, loadDefinition, loadUserConfig } from "@churn/definition";
import { agentDir } from "../../src/pi.ts";
import { fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { landed, pending, waking } from "../wait-state.ts";

makeRepo({ "README.md": "code\n" });
writeFileSync(join(HOME!, ".claude.json"), JSON.stringify({ projects: { [realpathSync(repo)]: { hasTrustDialogAccepted: true } } }));

const signIn = join(root, "sign-in");
mkdirSync(signIn);
writeFileSync(join(signIn, "auth.json"), "{}");
writeFileSync(
  join(CHURN_CONFIG_DIR!, "config.yaml"),
  `side: personal\naccounts: { personal: { piSignInDir: ${signIn} } }\ntrees: [{ path: ${root}, accounts: [personal] }]\n`,
);
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
copyFileSync(
  join(CHURN_STATE_DIR!, "pi-agent/models.json"),
  join(agentDir(CHURN_STATE_DIR!, join(signIn, "auth.json")), "models.json"),
);

// The preflight asks for Claude Code's version, and no Claude worker starts.
const bin = join(root, "bin");
mkdirSync(bin);
writeFileSync(join(bin, "claude"), "#!/bin/sh\necho 1.0.0\n");
chmodSync(join(bin, "claude"), 0o755);

function rows(sql: string, ...values: string[]): any[] {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { readOnly: true, timeout: 60_000 });
  try {
    return db.prepare(sql).all(...values).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}

test("an ordinary order lands through the new home", { timeout: TEST_LIMIT_MS }, async () => {
  const main = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
  // The adaptation order's lead and wake would run the starter's models.
  const idle = `if (["lead-run", "wake-run"].includes(process.argv[2])) process.exit(0);`;
  const onboarded = spawnSync(process.execPath, [main, "onboard", repo, "--id", "t", "--yes"], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.invalid",
      NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(idle)}`,
    },
  });
  assert.equal(onboarded.status, 0, onboarded.stderr);
  // The adaptation is in no lane and keeps its unreviewed patch route.
  assert.deepEqual(rows("SELECT lane FROM orders WHERE order_id = 't/adapt-the-factory'"), [{ lane: null }]);
  assert.deepEqual(rows("SELECT reviewed FROM home_patches WHERE order_id = 't/adapt-the-factory'"), [{ reviewed: 0 }]);
  assert.equal(churn(["cancel", "t/adapt-the-factory"]).status, 0);

  const [{ path, home }] = (await loadUserConfig(CHURN_CONFIG_DIR!)).factories as any[];
  const starter = await loadDefinition(directorySource(home.path));
  assert.ok(starter.ok, JSON.stringify(starter.problems));
  assert.deepEqual(Object.keys(starter.definition.lanes ?? {}), ["build", "architecture", "line-assembly"]);
  for (const [name, text] of Object.entries(foremanFactory())) {
    mkdirSync(dirname(join(home.path, name)), { recursive: true });
    writeFileSync(join(home.path, name), text);
  }
  git(home.path, "add", ".");
  git(home.path, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false",
    "commit", "-q", "-m", "test factory");
  const config = join(CHURN_CONFIG_DIR!, "config.yaml");
  writeFileSync(config, readFileSync(config, "utf8").replace(home.commit, git(home.path, "rev-parse", "HEAD")));
  assert.equal(path, realpathSync(repo));

  model.scripts.scratch = (prompt) =>
    prompt.includes("a new work order")
      ? [
          ["add_task", { role: "implementer", brief: "Do it.\n\nstub:\nwrite fixed yes\nsay Did it.\\nCOMMIT: fix: add the fixed marker\\nOUTCOME: done" }],
          ["start_attempt", { task: 1 }],
        ]
      : [];
  const goal = join(root, "goal.md");
  writeFileSync(goal, "The goal.\n");
  const made = churn(["order", "--title", "scratch", "--goal-file", goal, "--direct"]);
  assert.equal(made.status, 0, made.stderr);
  const order = () => rows("SELECT state, reason FROM orders WHERE order_id = 't/scratch'")[0];
  await until(
    () =>
      order().state === "blocked" ||
      (rows("SELECT 1 FROM tasks WHERE order_id = 't/scratch' AND state = 'passed'").length > 0 &&
        !pending("t/scratch") &&
        !waking("t/scratch")),
    "scratch to pass",
  );
  assert.equal(order().state, "open", order().reason);
  const merged = churn(["merge", "t/scratch"]);
  assert.equal(merged.status, 0, merged.stderr);
  await until(() => landed("t/scratch"), "scratch to land");
  assert.equal(order().state, "merged", order().reason);
  assert.equal(git(repo, "branch", "--list", "churn/scratch"), "");
  assert.ok(existsSync(join(repo, "fixed")));
  assert.equal(git(repo, "ls-files", ".factory"), "");
});
