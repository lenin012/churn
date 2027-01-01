// Every intake records the home's commit, and the work keeps it. The real hc and wt, and stub workers.
import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, finished, git, hc, HOME, makeRepo, repo, root, started, TEST_LIMIT_MS, worker,
} from "../env.ts";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { statePaths } from "@churn/journal";
import { pickFiles } from "../../src/checks.ts";
import { createRequest, type Db, finishRequest, openDb } from "../../src/db.ts";
import type { FeatureDraft, OrderDraft } from "../../src/draft.ts";
import { agentDir } from "../../src/pi.ts";
import { fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";

makeRepo({ "README.md": "code\n" });

/** A factory of the account `work`, whose `picked` check prints `word` and its files. */
function factory(word: string): Record<string, string> {
  const files = foremanFactory();
  const yaml = files[".factory/factory.yaml"]!
    .replace("account: personal", "account: work")
    .replace("  checks:\n", `  checks:\n    picked: { run: "false", runFiles: { run: "echo ${word}", files: "*.txt" } }\n`)
    .replace("checks: [fixed] }\n      to: end\n", `checks: [picked] }
      to: review
    review:
      worker: reviewer
      prompt: Review.
      to:
        - stage: work
          when: Changes.
          x-churn: { outcomes: [changes_requested] }
        - stage: end
          when: Approved.
          x-churn: { outcomes: [approve] }
    finish:
      worker: tester-fixer
      prompt: Verify.
      x-churn: { checks: [fixed] }
      to: end
`);
  return {
    ...files,
    ".factory/factory.yaml": yaml,
    ".factory/workers/reviewer/worker.md": worker("review"),
    ".factory/workers/tester-fixer/worker.md": worker("verify"),
  };
}

/** Writes the files into `dir` and commits them; returns the commit. */
function commitFiles(dir: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  git(dir, "add", ".");
  git(dir, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
    "commit", "-q", "-m", "files");
  return git(dir, "rev-parse", "HEAD");
}

const home = join(root, "home");
mkdirSync(home);
git(home, "init", "-q", "-b", "main");
const old = commitFiles(home, factory("old"));
const newer = commitFiles(home, factory("new"));

const signIn = join(root, "sign-in");
mkdirSync(signIn);
writeFileSync(join(signIn, "auth.json"), "{}");

// The foreman of a woken order talks to this, and does nothing.
await fakeModel(CHURN_STATE_DIR!, HOME!);
copyFileSync(
  join(CHURN_STATE_DIR!, "pi-agent/models.json"),
  join(agentDir(CHURN_STATE_DIR!, join(signIn, "auth.json")), "models.json"),
);

/** Only the account that the home names has a sign-in. */
function register(commit?: string) {
  const entry = commit ? `, home: { path: ${home}, commit: "${commit}" }` : "";
  writeFileSync(
    join(CHURN_CONFIG_DIR!, "config.yaml"),
    `side: personal\naccounts: { personal: { piSignInDir: ${join(root, "none")} }, work: { piSignInDir: ${signIn} } }\n` +
      `factories: [{ path: ${repo}${entry} }]\ntrees: [{ path: ${root}, accounts: [personal, work] }]\n`,
  );
}

function using<T>(run: (db: Db) => T): T {
  const db = openDb(statePaths(process.env, "t").db);
  try {
    return run(db);
  } finally {
    db.close();
  }
}
const pins = () =>
  using((db) => db.prepare("SELECT slug, home_commit FROM orders ORDER BY rowid").all().map((row) => [row.slug, row.home_commit]));

function succeeded(args: string[]) {
  const result = churn(args);
  assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`);
}

const draft: OrderDraft = {
  title: "Curated", kind: "fix", need: "n", evidence: [], outcome: [], acceptance: [],
  scope: { change: [], add: [], leave: [] }, decisions: { follows: [], needs_adr: null }, assumptions: [], decided: [],
};
const slice = (id: string, kind: OrderDraft["kind"]): FeatureDraft["slices"][number] => ({
  id, title: id, kind, change: "c", outcome: "o", proof: { check: "inspect", where: "a", shows: "b" },
  touches: [], adds: [], after: [],
});
const featureOfSlices = (title: string, slices: FeatureDraft["slices"]) => ({
  kind: "feature" as const,
  feature: { title, need: "n", evidence: [], decisions: draft.decisions, assumptions: [], decided: [], slices },
});

test("direct, curated and feature intake record the approved commit, with the home's sign-in", () => {
  register(old);
  const goal = join(root, "goal.md");
  writeFileSync(goal, "The goal.\n");
  succeeded(["order", "--title", "direct", "--goal-file", goal, "--direct"]);

  for (const result of [
    { kind: "order" as const, order: draft },
    featureOfSlices("Whole", [slice("w1", "feat"), slice("w2", "feat")]),
    featureOfSlices("Sliced", [slice("s1", "feat"), slice("s2", "spike")]),
  ]) {
    const request = using((db) => {
      const id = createRequest(db, { repo, text: "a request" });
      finishRequest(db, id, result);
      return id;
    });
    succeeded(["curate", "hand-in", request]);
  }

  const made = pins();
  assert.deepEqual(made.map(([slug]) => slug), ["direct", "curated", "whole", "s1", "s2", "land-sliced"]);
  for (const [slug, pin] of made) assert.equal(pin, old, slug as string);
});

const record = (runDir: string) => JSON.parse(readFileSync(join(runDir, "attempt.json"), "utf8"));
/** Whether a check of the attempt printed `line`. */
const printed = (runDir: string, line: string) =>
  readdirSync(join(runDir, "checks"), { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".log"))
    .some((name) => readFileSync(join(runDir, "checks", name), "utf8").includes(line));

async function attempt(order: string, script: string, meanwhile: () => void = () => {}) {
  const { terminal, runDir } = started("implementer", order, script);
  meanwhile();
  await finished(terminal);
  await hc.rm(terminal);
  return runDir;
}

const go = join(root, "go");
const done = "say Did it.\\nCOMMIT: feat: add picked file\\nOUTCOME: done";

test("a retry and a named check keep the pin, and a new order gets the new commit", { timeout: TEST_LIMIT_MS }, async () => {
  register(old);
  const first = await attempt("pinned", `write a.txt x\nwait ${go}\nchurn check picked a.txt\n${done}`, () => {
    register(newer);
    writeFileSync(go, "");
  });
  // Another tree, so that no earlier pass stands in for the run.
  const retry = await attempt("pinned", `write d.txt x\n${done}`);
  const fresh = await attempt("fresh", `write b.txt x\nchurn check picked b.txt\n${done}`);

  for (const [runDir, commit, line] of [[first, old, "old a.txt"], [retry, old, "old a.txt"], [fresh, newer, "new b.txt"]]) {
    assert.deepEqual([record(runDir!).homeCommit, record(runDir!).target], [commit, "main"], runDir);
    assert.ok(printed(runDir!, line!), `${runDir}: ${line}`);
  }
});

test("a legacy order has no pin and still picks its files", { timeout: TEST_LIMIT_MS }, async () => {
  commitFiles(repo, factory("legacy"));
  register();
  const runDir = await attempt("legacy", `write c.txt x\nchurn check picked c.txt\n${done}`);
  assert.equal(record(runDir).homeCommit, null);
  assert.equal(pins().find(([slug]) => slug === "legacy")![1], null);
  assert.ok(printed(runDir, "legacy c.txt"));

  // A record of the earlier code names no target, so the checkout does.
  const { worktree } = record(runDir);
  const check = record(runDir).checks[0];
  assert.deepEqual(await pickFiles(check, { repo, worktree }, git(worktree, "rev-parse", "HEAD^{tree}"), []), ["c.txt"]);
});
