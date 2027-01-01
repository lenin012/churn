// An order in a named lane lands through that lane's gate, as the current definition declares it (ADR 0081). The real hc,
// wt and git, a fake model, and stub workers.
import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, finished, git, hc, HOME, makeRepo, repo, root, started, TEST_LIMIT_MS, until,
  worker,
} from "../env.ts";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { addTask, createOrder, createRequest, type Db, openDb } from "../../src/db.ts";
import { agentDir } from "../../src/pi.ts";
import { pathsForNew } from "../../src/state.ts";
import { type Call, fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { mergeRow, orderState, pending, waking } from "../wait-state.ts";

const ledger = join(root, "ledger");
const hold = join(root, "hold");
const failing = (check: string) => join(root, `fail-${check}`);
const note = (what: string) => `echo ${what} $(git rev-parse HEAD) >> ${ledger}`;
const command = (check: string, then = "") => JSON.stringify(`${note(check)}; ${then}test ! -e ${failing(check)}`);

/** The factory-wide `fixed`, then `links` and the optional `extra` of the lane `docs`, and `smoke` of `hotfix`. */
function factory({ docs = true, links = "links", hotfix = true, smoke = "smoke" } = {}): Record<string, string> {
  const lane = (id: string, stage: string, role: string, checks: string, run: string) => `    ${id}:
      goal: Change ${id}.
      checks:
${checks}
      blueprint:
        worker: foreman
        start: { to: ${stage} }
        stages:
          ${stage}:
            worker: ${role}
            prompt: Do it.
            x-churn: { checks: [${run}] }
            to: end
`;
  const lanes =
    (docs
      ? lane("docs", "write", "writer",
        `        links: { run: ${command("links").replace("echo links", `echo ${links}`)} }\n` +
          `        extra: { run: ${command("extra")}, required: false }`, "links")
      : "") +
    (hotfix
      ? lane("hotfix", "repair", "fixer",
        `        smoke: { run: ${command("smoke").replace("echo smoke", `echo ${smoke}`)} }`, "smoke")
      : "");
  const held = `while test -e ${hold}; do sleep 0.1; done; ${note("end")}; `;
  const files = foremanFactory();
  const yaml = files[".factory/factory.yaml"]!
    .replace("  id: t\n", '  id: t\n  protectedPaths: ["guard-*"]\n')
    .replace("    target: main\n", "    target: main\n    policy: auto\n")
    .replace(/fixed: \{ run: .*\}/, () => `fixed: { run: ${command("fixed", held)} }`)
    .replace("\nblueprint:\n", () => `\n  lanes:\n${lanes}blueprint:\n`);
  return {
    ...files,
    ".factory/factory.yaml": yaml,
    ".factory/workers/writer/worker.md": worker("custom"),
    ".factory/workers/fixer/worker.md": worker("custom"),
  };
}

makeRepo(factory());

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
const approved = commitFiles(home, factory());
const withoutDocs = commitFiles(home, factory({ docs: false }));
const otherCommand = commitFiles(home, factory({ links: "links-again" }));

const signIn = join(root, "sign-in");
mkdirSync(signIn);
writeFileSync(join(signIn, "auth.json"), "{}");

const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
copyFileSync(
  join(CHURN_STATE_DIR!, "pi-agent/models.json"),
  join(agentDir(CHURN_STATE_DIR!, join(signIn, "auth.json")), "models.json"),
);

/** Without a commit, the factory is that of the repository itself. */
function register(commit?: string) {
  const entry = commit ? `, home: { path: ${home}, commit: "${commit}" }` : "";
  writeFileSync(
    join(CHURN_CONFIG_DIR!, "config.yaml"),
    `side: personal\naccounts: { personal: { piSignInDir: ${signIn} } }\n` +
      `factories: [{ path: ${repo}${entry} }]\ntrees: [{ path: ${root}, accounts: [personal] }]\n`,
  );
}
register(approved);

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

function order(slug: string, lane: string, homeCommit: string | null = approved) {
  using((db) =>
    createOrder(db, { factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h", homeCommit, lane }));
}

const script = (file: string) => `write ${file} yes\nsay Did it.\\nCOMMIT: feat: add ${file}\\nOUTCOME: done`;

/** An order whose one worker has passed, and which its foreman has left unmerged. */
async function passed(slug: string, lane: string, { file = slug, homeCommit = approved as string | null } = {}) {
  order(slug, lane, homeCommit);
  const { terminal } = started(lane === "docs" ? "writer" : "fixer", slug, script(file));
  await finished(terminal);
  await hc.rm(terminal);
  await until(() => !pending(`t/${slug}`) && !waking(`t/${slug}`), `${slug} to pass`);
}

/** The merge is over, and so is the wake that a failed one starts. */
const over = (slug: string) =>
  until(
    () => orderState(`t/${slug}`) !== "open" && !mergeRow(`t/${slug}`) && !waking(`t/${slug}`),
    `the merge of ${slug}`,
  );

async function merge(slug: string) {
  const result = churn(["merge", `t/${slug}`]);
  assert.equal(result.status, 0, result.stderr);
  await over(slug);
  return orderState(`t/${slug}`);
}

/** What the checks that ran since the last call were, with the commit of each. */
function ran(): [string, string][] {
  const lines = readFileSync(ledger, "utf8").trim().split("\n");
  rmSync(ledger);
  return lines.map((line) => line.split(" ") as [string, string]);
}
const names = () => ran().map(([name]) => name).filter((name) => name !== "end");

function commitOnMain(file: string) {
  writeFileSync(join(repo, file), "moved\n");
  git(repo, "add", file);
  git(repo, "commit", "-q", "-m", `main: ${file}`);
}

const rosterOrder = (slug: string) =>
  JSON.parse(churn(["roster", "--json"]).stdout).repos[0].orders.find((o: { slug: string }) => o.slug === slug);

test("a failing factory-wide check or addition blocks, and the other lane's additions never run", options, async () => {
  register(approved);
  await passed("blocks", "docs");
  ran();
  for (const check of ["fixed", "links", "extra"]) {
    commitOnMain(`main-${check}`);
    const target = git(repo, "rev-parse", "main");
    writeFileSync(failing(check), "");
    assert.equal(await merge("blocks"), "blocked", check);
    rmSync(failing(check));
    assert.equal(git(repo, "rev-parse", "main"), target, check);
    assert.deepEqual(names(), ["fixed", "links", "extra"], check);
  }
  commitOnMain("main-last");
  assert.equal(await merge("blocks"), "merged");
  assert.equal(git(repo, "log", "-1", "--format=%s", "main").trim(), "feat: add blocks");
  assert.deepEqual(names(), ["fixed", "links", "extra"]);
});

test("a proof of an earlier commit, or under another home commit or command, does not count", options, async () => {
  register(approved);
  await passed("proofs", "docs");
  ran();
  writeFileSync(failing("extra"), "");
  assert.equal(await merge("proofs"), "blocked");
  const first = ran().filter(([name]) => name !== "end");

  register(otherCommand);
  assert.equal(await merge("proofs"), "blocked");
  const second = ran().filter(([name]) => name !== "end");
  // The same commit, so only the home and the command differ.
  assert.deepEqual(second, first.map(([name, commit]) => [name === "links" ? "links-again" : name, commit]));

  commitOnMain("main-proofs");
  rmSync(failing("extra"));
  assert.equal(await merge("proofs"), "merged");
  const third = ran().filter(([name]) => name !== "end");
  assert.deepEqual(third.map(([name]) => name), ["fixed", "links-again", "extra"]);
  assert.notEqual(third[0]![1], first[0]![1]);
});

test("without a home, a named lane has the full gate, optional additions included", options, async () => {
  register();
  await passed("homeless", "docs", { homeCommit: null });
  ran();
  writeFileSync(failing("extra"), "");
  assert.equal(await merge("homeless"), "blocked");
  assert.deepEqual(names(), ["fixed", "links", "extra"]);
  rmSync(failing("extra"));
  register(approved);
});

test("orders of both lanes take turns in one test line", options, async () => {
  register(approved);
  await passed("turn-docs", "docs");
  await passed("turn-hotfix", "hotfix");
  ran();
  writeFileSync(hold, "");
  for (const slug of ["turn-docs", "turn-hotfix"]) assert.equal(churn(["merge", `t/${slug}`]).status, 0);
  await until(
    () => mergeRow("t/turn-docs")?.doing === "checking" && mergeRow("t/turn-hotfix")?.doing === "waiting",
    "one merge to check and the other to wait",
  );
  rmSync(hold);
  await over("turn-docs");
  await over("turn-hotfix");
  assert.deepEqual(ran().map(([name]) => name), ["fixed", "end", "links", "extra", "fixed", "end", "smoke"]);
  assert.equal(orderState("t/turn-hotfix"), "merged");
});

test("a protected path still needs the owner's merge", options, async () => {
  register(approved);
  model.scripts.guarded = (prompt): Call[] => {
    if (prompt.includes("a new work order")) {
      return [["add_task", { role: "writer", brief: `stub:\n${script("guard-file")}` }], ["start_attempt", { task: 1 }]];
    }
    return prompt.includes("(writer) ended.") ? [["merge", {}]] : [];
  };
  order("guarded", "docs");
  assert.equal(churn(["wake", "t/guarded"]).status, 0);
  await until(() => orderState("t/guarded") === "blocked" && !mergeRow("t/guarded"), "the foreman's merge to stop");
  await over("guarded");
  assert.match(rosterOrder("guarded").reason, /changes protected paths guard-file; only the owner merges it/);
  assert.equal(await merge("guarded"), "merged");
  ran();
});

test("a one-order feature uses its lane's gate", options, async () => {
  register(approved);
  await passed("feature", "docs");
  using((db) => {
    const request = createRequest(db, { repo, text: "a feature" });
    db.prepare("INSERT INTO one_order_features (order_id, request_id, reviewer, verifier) VALUES (?, ?, ?, ?)").run(
      "t/feature", request, "reviewer", "tester-fixer");
  });
  ran();
  writeFileSync(failing("extra"), "");
  assert.equal(await merge("feature"), "blocked");
  rmSync(failing("extra"));
  assert.deepEqual(names(), ["fixed", "links", "extra"]);
});

test("a lane that the current home lacks blocks both merges, and restoring it lets the order land", options, async () => {
  register(approved);
  model.scripts.removed = (prompt): Call[] => {
    if (prompt.includes("a new work order")) {
      return [["add_task", { role: "writer", brief: `stub:\n${script("removed")}` }], ["start_attempt", { task: 1 }]];
    }
    if (!prompt.includes("(writer) ended.")) return [];
    register(withoutDocs);
    return [["merge", {}]];
  };
  const target = git(repo, "rev-parse", "main");
  order("removed", "docs");
  assert.equal(churn(["wake", "t/removed"]).status, 0);
  await until(() => orderState("t/removed") === "blocked" && !waking("t/removed"), "the foreman's merge to be refused");

  const remedy = 'Restore the lane "docs" and run `churn merge t/removed`, or hand in a replacement order';
  const blocked = () => {
    const { reason } = rosterOrder("removed");
    assert.ok(reason.includes('no longer has the lane "docs"; its lanes are: hotfix'), reason);
    assert.ok(reason.includes(remedy), reason);
  };
  blocked();
  assert.equal(pending("t/removed"), false);
  assert.equal(mergeRow("t/removed"), undefined);

  const owner = churn(["merge", "t/removed"]);
  assert.equal(owner.status, 1, owner.stdout);
  assert.match(owner.stderr, /no longer has the lane "docs"/);
  blocked();
  assert.equal(git(repo, "rev-parse", "main"), target);

  register(approved);
  assert.equal(await merge("removed"), "merged");
});

test("a merge on a removed lane is only refused while a task is unfinished, and its queued start stays", options, async () => {
  register(approved);
  const queued = () => using((db) => db.prepare("SELECT n FROM queued_starts WHERE order_id = 't/unfinished'").all().length);
  using((db) => {
    const { orderId, eventId } = createOrder(db, {
      factory: "t", repo, slug: "unfinished", title: "unfinished", goal: "g", direct: true, definitionHash: "h",
      homeCommit: approved, lane: "docs",
    });
    const n = addTask(db, orderId, { role: "writer", brief: "b", checks: ["links"] });
    db.prepare("INSERT INTO queued_starts (order_id, n, event_id, queued_at) VALUES (?, ?, ?, ?)").run(
      orderId, n, eventId, new Date().toISOString());
  });
  register(withoutDocs);
  try {
    const result = churn(["merge", "t/unfinished"]);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /^task 1 is waiting$/m);
    assert.equal(orderState("t/unfinished"), "open");
    assert.equal(queued(), 1);
  } finally {
    // So that no wake of a later test starts it.
    using((db) => db.prepare("DELETE FROM queued_starts WHERE order_id = 't/unfinished'").run());
    register(approved);
  }
});

/** Commits `factory.yaml` of these options on the order's branch. */
function declare(slug: string, changed: Parameters<typeof factory>[0]) {
  const worktree = `${repo}.churn-${slug}`;
  writeFileSync(join(worktree, ".factory/factory.yaml"), factory(changed)[".factory/factory.yaml"]!);
  git(worktree, "commit", "-q", "-m", "declare other checks", ".factory/factory.yaml");
}

test("a home approval of a changed lane check names it, runs every lane's, and is refused when it fails", options, () => {
  register(approved);
  const approve = () => churn(["home", "approve", "--yes", "--commit", otherCommand]);
  const config = () => readFileSync(join(CHURN_CONFIG_DIR!, "config.yaml"), "utf8");

  writeFileSync(failing("links"), "");
  const refused = approve();
  rmSync(failing("links"));
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stdout, /changed checks: docs:links\./);
  assert.match(refused.stderr, /docs:links/);
  assert.ok(config().includes(approved));
  ran();

  const result = approve();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(names(), ["fixed", "links-again", "extra", "smoke"]);
  assert.ok(config().includes(otherCommand));
  register(approved);
});

test("an uncommitted edit of the factory is no change of the declared checks", options, async () => {
  register();
  await passed("dirty", "docs", { homeCommit: null });
  ran();
  const file = join(repo, ".factory/factory.yaml");
  writeFileSync(file, factory({ smoke: "uncommitted" })[".factory/factory.yaml"]!);
  try {
    assert.equal(await merge("dirty"), "merged");
    assert.deepEqual(names(), ["fixed", "links", "extra"]);
  } finally {
    git(repo, "checkout", "-q", "--", ".factory/factory.yaml");
    register(approved);
  }
});

test("a changed check of a sibling lane runs with the order's own gate, and only the owner merges it", options, async () => {
  register();
  model.scripts.sibling = (prompt): Call[] => {
    if (prompt.includes("a new work order")) {
      return [["add_task", { role: "writer", brief: `stub:\n${script("sibling")}` }], ["start_attempt", { task: 1 }]];
    }
    if (!prompt.includes("(writer) ended.")) return [];
    declare("sibling", { smoke: "smoke2" });
    return [["merge", {}]];
  };
  order("sibling", "docs", null);
  assert.equal(churn(["wake", "t/sibling"]).status, 0);
  await until(() => orderState("t/sibling") === "blocked" && !mergeRow("t/sibling"), "the foreman's merge to stop");
  await over("sibling");
  assert.match(rosterOrder("sibling").reason, /changes the declared checks hotfix:smoke; only the owner merges it/);
  ran();

  assert.equal(await merge("sibling"), "merged");
  assert.deepEqual(names(), ["fixed", "links", "extra", "smoke2"]);
  register(approved);
});

// After the test above, whose merge left `smoke2` on main.
test("a sibling lane's removed check runs as the target declares it", options, async () => {
  register();
  await passed("removal", "docs", { homeCommit: null });
  declare("removal", { hotfix: false });
  ran();
  assert.equal(await merge("removal"), "merged");
  assert.deepEqual(names(), ["fixed", "links", "extra", "smoke2"]);
  register(approved);
});
