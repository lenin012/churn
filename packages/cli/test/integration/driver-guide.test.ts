import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createOrder, openDb, setWorkerHarness } from "../../src/db.ts";
import { pages } from "../../src/driver-guide-pages.ts";
import { guideText } from "../../src/driver-guide.ts";
import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, cli, git, makeRepo, PROJECT_STATE_DIR, repo, root, worker,
} from "../env.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { auditGuide } from "../guide-usage.ts";
import { pin } from "../release-env.ts";

const alternate = (model: string) => `x-churn:\n  alternateHarness: { type: codex, model: ${model}, effort: high }\n`;

/** A factory on Claude Code, whose planner and implementer can be switched. */
function factoryFiles(): Record<string, string> {
  const files = foremanFactory();
  files[".factory/factory.yaml"] = files[".factory/factory.yaml"]!
    .replace("    type: stub\n    model: none\n", "    type: claude-code\n    model: sonnet\n");
  files[".factory/workers/planner/worker.md"] = worker("spec", alternate("gpt-6.2-sol"));
  files[".factory/workers/implementer/worker.md"] = worker("implement", alternate("gpt-6.1-terra"));
  return files;
}

const files = factoryFiles();
makeRepo(files);

const outside = join(root, "outside");
mkdirSync(outside);

const configFile = join(CHURN_CONFIG_DIR!, "config.yaml");
const records = join(PROJECT_STATE_DIR, "churn.sqlite");
const factoryFile = join(repo, ".factory/factory.yaml");
const definition = files[".factory/factory.yaml"]!;
/** The same with one more protected pattern. */
const edited = definition.replace("  limits:\n", "  protectedPaths: [\"later/**\"]\n  limits:\n");

const config = (factories: string, extra = "", account = "{}") =>
  writeFileSync(configFile, `accounts:\n  personal: ${account}\n  work: {}\n${extra}factories:\n${factories}`);
const register = () => config(`  - path: ${repo}\n`);

function projectGuide() {
  const result = churn(["guide", "project"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  return result.stdout;
}

function refusedProject(message: RegExp, cwd = repo) {
  const result = spawnSync(process.execPath, [cli, "guide", "project"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 1, result.stdout);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, message);
  assert.ok(!result.stderr.includes(root), result.stderr);
  assert.ok(!result.stderr.includes("SECRET"), result.stderr);
}

test("the index and each page print as the reader gives them, also outside a repository", async () => {
  for (const topic of [undefined, ...Object.keys(pages)]) {
    const args = topic === undefined ? ["guide"] : ["guide", topic];
    const inside = churn(args);
    assert.equal(inside.status, 0, inside.stderr);
    assert.equal(inside.stdout, `${await guideText(topic)}\n`);
    // With no side declared, other commands print a warning.
    assert.equal(inside.stderr, "");
    const elsewhere = spawnSync(process.execPath, [cli, ...args], { cwd: outside, encoding: "utf8" });
    assert.equal(elsewhere.status, 0, elsewhere.stderr);
    assert.equal(elsewhere.stdout, inside.stdout);
    const named = churn([...args, "--repo", outside]);
    assert.equal(named.status, 0, named.stderr);
    assert.equal(named.stdout, inside.stdout);
  }
});

test("the pages match what `churn --help` shows", () => {
  const help = churn(["--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.deepEqual(auditGuide(help.stdout, pages), { undocumented: [], unknown: [] });
});

test("the usage audit covers the skill lookup", () => {
  const help = churn(["--help"]).stdout;
  const without = Object.fromEntries(Object.entries(pages)
    .map(([topic, text]) => [topic, text.split("\n").filter((line) => !line.includes("`churn --skill`")).join("\n")]));
  assert.deepEqual(auditGuide(help, without), { undocumented: ["--skill"], unknown: [] });
});

test("the CLI refuses unknown topics and unsupported arguments", () => {
  for (const topic of ["nothing-here", "constructor"]) {
    const result = churn(["guide", topic]);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^unknown topic; the topics are workflow, /);
    assert.ok(!result.stderr.includes(topic));
  }
  for (const args of [["guide", "workflow", "extra"], ["guide", "--json"], ["guide", "--repo", " "], ["guide", "--repo="]]) {
    const result = churn(args);
    assert.equal(result.status, 1, args.join(" "));
    assert.equal(result.stdout, "", args.join(" "));
    assert.match(result.stderr, /^usage:/, args.join(" "));
  }
});

test("the authority page gives the marked-shell rule", () => {
  const result = churn(["guide", "driver-authority"]);
  assert.equal(result.status, 0, result.stderr);
  const page = result.stdout.replaceAll(/\n +/g, " ").replaceAll("\n", " ");
  for (const part of [
    "churn driver-grant issue", "churn driver-grant revoke", "public_name", "\"carriedBy\": \"driver\"",
    "Carried by the driver",
  ]) {
    assert.ok(page.includes(part), part);
  }
});

test("a worker may not read the guide", () => {
  const result = churn(["guide"], { CHURN_WORKER: "1" });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /a worker may run no churn command/);
});

test("the selected release prints its own pages", async () => {
  const state = join(root, "released-state");
  const tree = await pin(state, "guide", "GUIDE");
  const source = join(tree, "packages/cli/src/driver-guide-pages.ts");
  const text = readFileSync(source, "utf8");
  const edited = text.replace('"# Workflow",', '"# Workflow of the release",');
  assert.notEqual(edited, text);
  writeFileSync(source, edited);
  const result = churn(["guide", "workflow"], { CHURN_STATE_DIR: state });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^# Workflow of the release\n/);
  register();
  const live = churn(["guide", "project"], { CHURN_STATE_DIR: state });
  assert.equal(live.status, 0, live.stderr);
  assert.match(live.stdout, /^Selected runtime: guide, no recorded version$/m);
});

test("a project that cannot be read gives a fixed diagnostic without paths", () => {
  const message = /^the project here is not registered or not admitted; `churn driver-floor/;
  register();
  refusedProject(message, outside);
  config("  []\n");
  refusedProject(message);
  config(`  - path: ${repo}\n`, `trees:\n  - { path: ${root}, accounts: [work] }\n`);
  refusedProject(message);
  const invalid = { mcpServers: { docs: { url: "https://SECRET-URL.invalid", tools: "SECRET-TOOLS" } } };
  config(`  - path: ${repo}\n    driver: ${JSON.stringify(invalid)}\n`);
  refusedProject(message);
});

test("the project page names this project's driver resources and nothing else of them", () => {
  const skill = (name: string) => {
    const folder = join(root, "SECRET-FOLDER", name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "SKILL.md"), "SECRET-SKILL-TEXT\n");
    return folder;
  };
  const mine = {
    mcpServers: {
      "my-web": { url: "https://SECRET-URL.invalid", headers: { "X-SECRET-HEADER": "SECRET-VALUE" }, tools: ["search"] },
      "my-local": { command: "SECRET-COMMAND", args: ["SECRET-ARG"], env: { SECRET_NAME: "SECRET-ENV" }, tools: [] },
    },
    skills: [skill("my-skill")],
  };
  const theirs = { mcpServers: { "their-server": { command: "true", tools: ["their-tool"] } }, skills: [skill("their-skill")] };
  config(`  - path: ${repo}\n    driver: ${JSON.stringify(mine)}\n` +
    `  - path: ${outside}\n    driver: ${JSON.stringify(theirs)}\n`);
  const page = projectGuide();
  assert.match(page, /^- my-web \(search\)\n- my-local \(no tools listed\)\nDeclared driver skills:\n- my-skill$/m);
  assert.ok(!page.includes("SECRET"), page);
  assert.ok(!page.includes(root), page);
  assert.ok(!page.includes("their"), page);
  register();
});

test("the project page shows the live definition and creates no database", async () => {
  register();
  const page = projectGuide();
  assert.match(page, /^Definition: the checkout$/m);
  assert.match(page, /^Latest driver grant: none$/m);
  assert.match(page, /^- implementer: claude-code, sonnet$/m);
  assert.equal(page, `${await guideText("project", repo)}\n`);
  assert.equal(churn(["guide", "project", "--repo", repo]).stdout, page);
  assert.equal(existsSync(records), false);
  assert.equal(existsSync(join(CHURN_STATE_DIR!, "churn.sqlite")), false);

  writeFileSync(factoryFile, edited);
  assert.match(projectGuide(), /^- later\/\*\*$/m);
  writeFileSync(factoryFile, definition);
  assert.ok(!projectGuide().includes("later"));
});

test("an invalid definition is refused without its text", () => {
  register();
  writeFileSync(factoryFile, definition.replace("attempts: 2", "attempts: SECRET-VALUE"));
  refusedProject(/^the factory definition does not load; `churn worker-harness` shows why\n$/);
  writeFileSync(factoryFile, definition);
});

test("the owner's choice shows the effective Codex models, and reading leaves the database as it is", () => {
  register();
  const db = openDb(records);
  setWorkerHarness(db, repo, "codex");
  db.close();
  const before = readFileSync(records);
  const page = projectGuide();
  assert.match(page, /^Owner's worker harness choice: codex, chosen \d{4}-/m);
  assert.match(page, /^- planner: codex, gpt-6\.2-sol, effort high$/m);
  assert.match(page, /^- implementer: codex, gpt-6\.1-terra, effort high$/m);
  assert.deepEqual(readFileSync(records), before);
});

test("a marked shell may not issue or revoke a grant, and an unmarked one may", () => {
  config(`  - path: ${repo}\n`, `side: personal\ntrees:\n  - { path: ${root}, accounts: [personal] }\n`);
  openDb(records).close();
  const rows = () => {
    const db = new DatabaseSync(records, { readOnly: true });
    const all = ["grants", "operations"].map((table) => db.prepare(`SELECT * FROM ${table}`).all());
    db.close();
    return all;
  };
  const issue = (target: string, env: Record<string, string> = {}) =>
    churn(["driver-grant", "issue", "--repo", target, "--until", "2099-01-01T00:00:00Z"], env);
  const revoke = (env: Record<string, string> = {}) =>
    churn(["driver-grant", "revoke", "--repo", repo], env);
  const refused = (result: ReturnType<typeof churn>, action: string, mark: string) => {
    assert.equal(result.status, 1, result.stdout);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr,
      `\`churn driver-grant ${action}\` is the owner's: run it in a terminal of your own (${mark} is set)\n`);
  };
  const marks = [["CHURN_DRIVER", "1"], ["CHURN_DRIVER", ""], ["CHURN_FOREMAN", "1"]] as const;

  const before = rows();
  for (const [mark, value] of marks) refused(issue(repo, { [mark]: value }), "issue", mark);
  refused(issue(outside, { CHURN_DRIVER: "1" }), "issue", "CHURN_DRIVER");
  assert.deepEqual(rows(), before);

  const issued = issue(repo);
  assert.equal(issued.status, 0, issued.stderr);
  const granted = rows();
  for (const [mark, value] of marks) refused(revoke({ [mark]: value }), "revoke", mark);
  assert.deepEqual(rows(), granted);
  assert.match(projectGuide(), /^Latest driver grant: active, /m);

  const revoked = revoke();
  assert.equal(revoked.status, 0, revoked.stderr);
  assert.match(projectGuide(), /^Latest driver grant: revoked/m);
  register();
});

test("a live grant shows its actions and expiry", () => {
  // Only an installation with a side can grant.
  config(`  - path: ${repo}\n`, `side: personal\ntrees:\n  - { path: ${root}, accounts: [personal] }\n`);
  const issued = churn(["driver-grant", "issue", "--repo", repo, "--until", "2099-01-01T00:00:00Z"]);
  assert.equal(issued.status, 0, issued.stderr);
  const page = projectGuide();
  assert.match(page, /^Latest driver grant: active, expiry 2099-01-01T00:00:00\.000Z$/m);
  assert.match(page, /^Granted relay operations: answer, hand-in, reply, hold, release, retire-task$/m);
});

test("account values, secrets, commands and paths stay out of the page", () => {
  config(`  - path: ${repo}\n`, "secrets:\n  token: { command: [echo, SECRET-COMMAND] }\n",
    "{ env: { MY_TOKEN: SECRET-ENV } }");
  writeFileSync(factoryFile, definition
    .replace(/fixed: \{ run: .*\}$/m, "fixed: { run: \"echo SECRET-RUN\" }")
    .replace("  limits:\n", "  protectedPaths: [\"docs/**\", /etc/SECRET-PATH]\n  limits:\n"));
  const page = projectGuide();
  assert.match(page, /^- docs\/\*\*\nProtected patterns not shown: 1$/m);
  assert.ok(!page.includes("SECRET"), page);
  assert.ok(!page.includes(root), page);
  writeFileSync(factoryFile, definition);
  register();
});

test("with a project home, only an approved commit shows", () => {
  const home = join(root, "home");
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(home, name)), { recursive: true });
    writeFileSync(join(home, name), text);
  }
  git(home, "init", "-q", "-b", "main");
  const commit = (message: string) => {
    git(home, "add", ".");
    git(home, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
      "commit", "-q", "-m", message);
    return git(home, "rev-parse", "HEAD");
  };
  const approve = (sha: string) => config(`  - path: ${repo}\n    home: { path: ${home}, commit: ${sha} }\n`);
  const first = commit("factory");
  writeFileSync(join(home, ".factory/factory.yaml"), edited);
  const second = commit("later");

  approve(first);
  const before = projectGuide();
  assert.match(before, new RegExp(`^Definition: project home at approved commit ${first}$`, "m"));
  assert.ok(!before.includes("later"));
  assert.ok(!before.includes(home));
  approve(second);
  assert.match(projectGuide(), /^- later\/\*\*$/m);
  register();
});

test("a shared database with records of the project is the one read", () => {
  register();
  const path = join(CHURN_STATE_DIR!, "churn.sqlite");
  const shared = openDb(path);
  createOrder(shared, {
    factory: "t", repo, slug: "shared", title: "Shared order", goal: "goal", direct: true, definitionHash: "hash",
  });
  setWorkerHarness(shared, repo, "claude-code");
  shared.close();
  // The project's own database says codex.
  assert.match(projectGuide(), /^Owner's worker harness choice: claude-code, /m);
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
});

test("unreadable records are refused without a migration", () => {
  register();
  const message = /^the project's records cannot be read; run `churn reconcile`, then try again\n$/;
  const db = new DatabaseSync(records);
  db.exec("UPDATE schema_version SET version = 1");
  db.close();
  const before = readFileSync(records);
  refusedProject(message);
  assert.deepEqual(readFileSync(records), before);

  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${records}${suffix}`, { force: true });
  writeFileSync(records, "not a database, SECRET-BYTES");
  refusedProject(message);
  assert.equal(readFileSync(records, "utf8"), "not a database, SECRET-BYTES");
});
