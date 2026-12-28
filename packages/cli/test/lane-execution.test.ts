// A named lane constrains its order's foreman and workers (ADR 0081). The real hc and wt, a fake model, and stub workers.
import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, git, HOME, makeRepo, repo, root, TEST_LIMIT_MS, until, worker,
} from "./env.ts";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { createOrder, type Db, openDb } from "../src/db.ts";
import { agentDir } from "../src/pi.ts";
import { start } from "../src/start.ts";
import { pathsForNew } from "../src/state.ts";
import { fakeModel } from "./fake.ts";
import { foremanFactory } from "./foreman-factory.ts";
import { waking } from "./wait-state.ts";

makeRepo({ "README.md": "code\n" });

const lane = (id: string, goal: string, stage: string, role: string, check: string) => `    ${id}:
      goal: ${goal}
      checks:
        ${check}: { run: "echo old-${check}" }
      blueprint:
        worker: foreman
        start: { to: ${stage} }
        stages:
          ${stage}:
            worker: ${role}
            prompt: Do it.
            x-churn: { checks: [${check}] }
            to: end
`;
const docs = lane("docs", "Change the documents.", "write", "writer", "links");
const hotfix = lane("hotfix", "Fix an urgent bug.", "repair", "fixer", "smoke");

function factory(lanes: string): Record<string, string> {
  const files = foremanFactory();
  const yaml = files[".factory/factory.yaml"]!
    .replace("    attempts: 2\n", "    attempts: 2\n    workers: 1\n")
    .replace("\nblueprint:\n", `\n  lanes:\n${lanes}blueprint:\n`);
  return {
    ...files,
    ".factory/factory.yaml": yaml,
    ".factory/workers/writer/worker.md": worker("custom"),
    ".factory/workers/fixer/worker.md": worker("custom"),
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
const old = commitFiles(home, factory(docs + hotfix));
/** The approved home that no longer has the lane `docs`. */
const newer = commitFiles(home, factory(hotfix));

const signIn = join(root, "sign-in");
mkdirSync(signIn);
writeFileSync(join(signIn, "auth.json"), "{}");

const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
copyFileSync(
  join(CHURN_STATE_DIR!, "pi-agent/models.json"),
  join(agentDir(CHURN_STATE_DIR!, join(signIn, "auth.json")), "models.json"),
);

function register(commit: string) {
  writeFileSync(
    join(CHURN_CONFIG_DIR!, "config.yaml"),
    `side: personal\naccounts: { personal: { piSignInDir: ${signIn} } }\n` +
      `factories: [{ path: ${repo}, home: { path: ${home}, commit: "${commit}" } }]\n` +
      `trees: [{ path: ${root}, accounts: [personal] }]\n`,
  );
}
register(old);

const options = { timeout: TEST_LIMIT_MS };

function using<T>(run: (db: Db) => T): T {
  const path = pathsForNew(repo, "t").db;
  mkdirSync(dirname(path), { recursive: true });
  const db = openDb(path);
  try {
    return run(db);
  } finally {
    db.close();
  }
}
const rows = (sql: string, ...values: string[]) =>
  using((db) => db.prepare(sql).all(...values).map((row) => ({ ...row }) as Record<string, any>));
const blocked = (slug: string) =>
  until(
    () => rows("SELECT state FROM orders WHERE slug = ?", slug)[0]!.state === "blocked" && !waking(`t/${slug}`),
    `${slug} to block`,
  );
/** What each tool call about the order answered. */
const answers = (slug: string) =>
  rows(
    "SELECT d.result FROM decisions d JOIN events e USING (event_id) WHERE e.order_id = ? ORDER BY d.rowid",
    `t/${slug}`,
  ).map((row) => row.result as string);

function order(slug: string, named?: string) {
  using((db) =>
    createOrder(db, {
      factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h", homeCommit: old, lane: named,
    }));
}

function briefFile(slug: string, script: string) {
  const path = join(root, `${slug}.md`);
  writeFileSync(path, `# Work on ${slug}\n\nstub:\n${script}\n`);
  return path;
}

test("each lane's foreman sees only its own stages, roles and checks", options, async () => {
  const own = { docs: ["write", "writer", "links"], hotfix: ["repair", "fixer", "smoke"] };
  for (const [id, other] of [["docs", "hotfix"], ["hotfix", "docs"]] as const) {
    const [stage, role, check] = own[id];
    const [, foreignRole, foreignCheck] = own[other];
    const slug = `see-${id}`;
    model.scripts[slug] = () => [
      ["add_task", { role: foreignRole, brief: "b" }],
      ["add_task", { role, brief: "b" }],
    ];
    order(slug, id);
    assert.equal(churn(["wake", `t/${slug}`]).status, 0);
    await blocked(slug);

    const prompt = model.prompts[slug]![0]!;
    assert.match(prompt, new RegExp(`^Roles that may have a task: ${role}$`, "m"));
    assert.match(prompt, new RegExp(`^Lane: ${id}\n  Goal: .*\n  Entry stage: ${stage}$`, "m"));
    assert.ok(prompt.includes(`${stage}: worker ${role} (custom); checks: ${check}; gate: none\n      to end on done`), prompt);
    assert.ok(prompt.includes(`Landing needs these checks: fixed, ${check}\n`), prompt);
    assert.ok(prompt.includes("skip a kind that the lane lacks"), prompt);
    // Not the role's name alone: the lane section's own "tester-fixer" holds "fixer".
    assert.doesNotMatch(prompt, new RegExp(`worker ${foreignRole}\\b|\\b${foreignCheck}\\b`));
    assert.deepEqual(answers(slug), [
      `refused: "${foreignRole}" is not a role that may have a task in lane "${id}"; the roles are: ${role}`,
      `added task 1 for the ${role}`,
    ]);
    assert.deepEqual(rows("SELECT checks FROM tasks WHERE order_id = ?", `t/${slug}`), [{ checks: `["${check}"]` }]);
  }

  order("implicit");
  assert.equal(churn(["wake", "t/implicit"]).status, 0);
  await blocked("implicit");
  assert.doesNotMatch(model.prompts.implicit![0]!, /^Lane:|Landing needs/m);
});

test("a start takes only the lane's roles, and a new one needs a lane", options, async () => {
  const brief = briefFile("refused", "say Did it.\\nOUTCOME: done");
  order("in-docs", "docs");
  await assert.rejects(start({ role: "fixer", brief, order: "in-docs", repo }), /unknown role "fixer"/);
  await assert.rejects(
    start({ role: "writer", brief, order: "in-docs", repo, lane: "hotfix" }),
    /is in lane "docs", not in lane "hotfix"/,
  );
  assert.deepEqual(rows("SELECT 1 FROM attempts WHERE order_id = 't/in-docs'"), []);

  const choices = /docs: Change the documents\.\n {2}hotfix: Fix an urgent bug\./;
  for (const [named, problem] of [[undefined, /a lane is required/], ["nope", /there is no lane "nope"/]] as const) {
    await assert.rejects(start({ role: "writer", brief, order: "unmade", repo, lane: named }), (error: Error) => {
      assert.match(error.message, problem);
      assert.match(error.message, choices);
      return true;
    });
  }
  assert.deepEqual(rows("SELECT 1 FROM orders WHERE slug = 'unmade'"), []);
});

test("a queued start and its retry keep the lane and the pinned home", options, async () => {
  const go = join(root, "go");
  order("busy", "hotfix");
  const brief = briefFile("busy", `wait ${go}\nsay Did it.\\nOUTCOME: done`);
  const busy = churn(["start", "fixer", "--brief", brief, "--order", "busy"]);
  assert.equal(busy.status, 0, busy.stderr);

  let asked = 0;
  model.scripts.queued = () => {
    asked++;
    if (asked === 1) {
      return [
        ["add_task", { role: "writer", brief: "# Write\n\nstub:\nsay Not yet.\\nOUTCOME: failed\n" }],
        ["start_attempt", { task: 1 }],
      ];
    }
    return asked === 2 ? [["start_attempt", { task: 1 }]] : [];
  };
  order("queued", "docs");
  assert.equal(churn(["wake", "t/queued"]).status, 0);
  await until(
    () => rows("SELECT 1 FROM queued_starts WHERE order_id = 't/queued'").length && !waking("t/queued"),
    "the start to queue",
  );

  register(newer);
  writeFileSync(go, "");
  await until(() => asked >= 3, "the end of the retry");
  await blocked("queued");

  const attempts = rows("SELECT run_dir FROM attempts WHERE order_id = 't/queued' ORDER BY rowid");
  assert.equal(attempts.length, 2, answers("queued").join("\n"));
  for (const { run_dir: runDir } of attempts) {
    const record = JSON.parse(readFileSync(join(runDir, "attempt.json"), "utf8"));
    assert.equal(record.homeCommit, old, runDir);
    assert.deepEqual(record.checks.map((check: { name: string; run: string }) => [check.name, check.run]), [
      ["links", "echo old-links"],
    ]);
  }
  assert.match(model.prompts.queued![1]!, /^Lane: docs$/m);
});
