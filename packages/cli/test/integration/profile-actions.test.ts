// Commands that act on an order or request by id, on an installation with a side. No model runs.
import { CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, git, makeRepo, repo, root, TEST_LIMIT_MS, until } from "../env.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { statePaths } from "@churn/journal";
import { createOrder, createRequest, type Db, finishRequest, holdOrder, once, openDb, orderById } from "../../src/db.ts";
import { foremanFactory } from "../foreman-factory.ts";

makeRepo({
  ...foremanFactory(),
  ".factory/workers/curator/worker.md": "---\nharness:\n  type: pi\n  model: a/b\n  reasoningLevel: high\n---\nCurate.\n",
});

const copy = join(root, "copy");
git(root, "clone", "-q", repo, copy);

const file = join(root, "text.md");
writeFileSync(file, "text\n");

// A synthetic sign-in, which a reply asks for before it is stored.
const signIn = join(root, "sign-in");
mkdirSync(signIn);
writeFileSync(join(signIn, "auth.json"), '{"synthetic":true}');

const sided = (factories = [repo], trees: string[] = [root]) =>
  writeFileSync(
    join(CHURN_CONFIG_DIR!, "config.yaml"),
    `side: personal\naccounts: { personal: { piSignInDir: ${signIn} } }\n` +
      `factories: [${factories.map((path) => `{ path: ${path} }`).join(", ")}]\n` +
      `trees: [${trees.map((path) => `{ path: ${path}, accounts: [personal] }`).join(", ")}]\n`,
  );

function using<T>(run: (db: Db) => T): T {
  const db = openDb(statePaths(process.env, "t").db);
  try {
    return run(db);
  } finally {
    db.close();
  }
}

/** A held order, so that a wake of it asks no model. */
const seedOrder = (slug: string, of = repo) =>
  using((db) => {
    const { orderId } = createOrder(db, {
      factory: "t", repo: of, slug, title: slug, goal: "g", direct: true, definitionHash: "h",
    });
    holdOrder(db, orderId, "owner");
    return orderId;
  });

const seedRequest = (of = repo) => using((db) => createRequest(db, { repo: of, text: "a request" }));

const asked = (requestId: string) =>
  using((db) =>
    finishRequest(db, requestId, {
      kind: "questions",
      questions: [{ field: "f", question: "q?", options: ["a", "b"], default: "a", blocks: true }],
    }),
  );

const rows = () =>
  using((db) =>
    Object.fromEntries(
      ["orders", "events", "requests", "request_entries", "command_keys", "holds"].map((table) => [
        table,
        db.prepare(`SELECT * FROM ${table}`).all().map((row) => ({ ...row })),
      ]),
    ),
  );

const logs = () =>
  readdirSync(CHURN_STATE_DIR!, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".log"));

function refused(args: string[]) {
  const result = churn(args);
  assert.equal(result.status, 1, args.join(" "));
  assert.ok(!result.stderr.trim().includes("\n"), result.stderr);
  return result.stderr;
}

function printed(args: string[]) {
  const result = churn(args);
  assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

test("every command by id is refused and writes nothing", () => {
  const order = seedOrder("by-id");
  const request = seedRequest();
  asked(request);
  const killed = seedRequest();
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  using((db) => db.prepare("UPDATE requests SET runner_pid = ? WHERE request_id = ?").run(dead, killed));
  using((db) => once(db, "say", "seeded", () => ({ order, slug: "by-id", event: "e" })));
  const before = rows();

  const commands = [
    ["say", order, "--text-file", file],
    ["say", order, "--text-file", file, "--key", "refused"],
    ["release", order],
    ["cancel", order],
    ["retire-task", order, "1", "--reason", "x"],
    ["hold", order],
    ["wake", order],
    ["merge", order],
    ["curate", "answer", request, "--text-file", file],
    ["curate", "answer", killed, "--text-file", file],
    ["curate", "hand-in", request],
    ["curate", "new", "--text-file", file, "--key", "refused"],
    ["wake-run", order],
    ["merge-run", order],
    ["curate-run", killed],
    ["lead-run", repo],
  ];
  for (const [withdraw, remedy] of [
    [() => sided([]), /Add "- path: /],
    [() => sided([repo], []), /Add a trees: entry/],
  ] as const) {
    withdraw();
    for (const args of commands) assert.match(refused(args), remedy, args.join(" "));
  }
  assert.deepEqual(rows(), before);
  assert.deepEqual(logs(), []);
});

test("an admitted repeat prints the first result, whatever else it names", () => {
  sided();
  const order = seedOrder("first");
  const elsewhere = seedOrder("elsewhere", copy);
  const request = seedRequest();
  const other = seedRequest(copy);
  const result = { order, slug: "first", event: "e" };
  using((db) => {
    once(db, "say", "k", () => result);
    once(db, "curate new", "k", () => ({ request }));
    once(db, "curate answer", "k", () => ({ request }));
  });
  const before = rows();

  assert.deepEqual(printed(["say", elsewhere, "--text-file", file, "--key", "k"]), result);
  assert.deepEqual(printed(["curate", "new", "--text-file", file, "--key", "k", "--repo", copy]), { request });
  assert.deepEqual(printed(["curate", "answer", other, "--text-file", file, "--key", "k"]), { request });
  assert.deepEqual(rows(), before);
  assert.deepEqual(logs(), []);
});

test("a repeat of a refused repository's result fails, whatever else it names", () => {
  sided();
  const order = seedOrder("admitted");
  const elsewhere = seedOrder("refused-result", copy);
  const request = seedRequest();
  const other = seedRequest(copy);
  using((db) => {
    once(db, "say", "far", () => ({ order: elsewhere, slug: "refused-result", event: "e" }));
    once(db, "curate new", "far", () => ({ request: other }));
    once(db, "curate answer", "far", () => ({ request: other }));
  });

  for (const args of [
    ["say", order, "--text-file", file, "--key", "far"],
    ["curate", "new", "--text-file", file, "--key", "far"],
    ["curate", "answer", request, "--text-file", file, "--key", "far"],
  ]) {
    assert.ok(refused(args).includes(copy), args.join(" "));
  }
});

test("a refused key works once the repository is admitted again", () => {
  const order = seedOrder("again");
  sided([]);
  refused(["say", order, "--text-file", file, "--key", "again"]);
  sided();
  assert.equal(printed(["say", order, "--text-file", file, "--key", "again"]).order, order);
});

test("a merge whose worktree lies outside the trees leaves the branch unmoved", { timeout: TEST_LIMIT_MS }, async () => {
  const worktree = join(root, "repo.merge-me");
  git(repo, "worktree", "add", "-q", "-b", "churn/merge-me", worktree);
  git(worktree, "commit", "-q", "--allow-empty", "-m", "work");
  // So that a rebase would move the branch.
  git(repo, "commit", "-q", "--allow-empty", "-m", "later");
  const head = git(worktree, "rev-parse", "HEAD");
  const order = using((db) => {
    const { orderId } = createOrder(db, {
      factory: "t", repo, slug: "merge-me", title: "merge me", goal: "g", direct: true, definitionHash: "h",
    });
    db.prepare(
      `INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
       VALUES (?, ?, 1, 'implementer', 'b', 'passed', '[]', '2026-01-01', '2026-01-01')`,
    ).run(`${orderId}#1`, orderId);
    return orderId;
  });

  sided([repo], [repo]);
  printed(["merge", order]);
  const reason = await until(() => {
    const { state, reason } = using((db) => orderById(db, order));
    return state === "blocked" && reason;
  }, "the merge to be refused");
  assert.match(reason, /outside every tree/);
  assert.equal(git(repo, "rev-parse", "refs/heads/churn/merge-me"), head);
});
