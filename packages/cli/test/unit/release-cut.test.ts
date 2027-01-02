import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequest, openDb } from "../../src/db.ts";
import { cutRelease, releaseLandings } from "../../src/release-cut.ts";
import { compareVersions, releaseTags, stableVersion } from "../../src/release-tags.ts";

test("stable tags are canonical and compare without numeric precision loss", () => {
  assert.equal(stableVersion("v01.2.3"), undefined);
  assert.equal(stableVersion("v1.2.3-rc1"), undefined);
  assert.ok(compareVersions("v9007199254740993.0.0", "v9007199254740992.9.9") > 0);
  assert.ok(compareVersions("v1.10.0", "v1.9.99") > 0);
});

const runCut = async (cut: typeof cutRelease, version: string, answers: string[], onPrompt?: (index: number) => void) => {
  const input = new PassThrough();
  const descriptor = Object.getOwnPropertyDescriptor(process, "stdin")!;
  const write = process.stdout.write;
  const log = console.log;
  let prompt = 0;
  let output = "";
  Object.defineProperty(process, "stdin", { configurable: true, value: input });
  console.log = (...args: unknown[]) => { output += `${args.join(" ")}\n`; };
  process.stdout.write = ((chunk: string | Uint8Array) => {
    output += String(chunk);
    const index = prompt++;
    onPrompt?.(index);
    queueMicrotask(() => { if (index < answers.length) input.write(`${answers[index]}\n`); else input.end(); });
    return true;
  }) as typeof process.stdout.write;
  try { await cut(version); return output; }
  finally { process.stdout.write = write; console.log = log; Object.defineProperty(process, "stdin", descriptor); input.destroy(); }
};

test("cuts annotated releases from pinned Git history and leaves refs alone on refusal", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-cut-")));
  const repo = join(root, "source");
  const state = join(root, "state");
  const oldCwd = process.cwd();
  const names = ["CHURN_STATE_DIR", "CHURN_CONFIG_DIR", "HC_SESSION", "CHURN_WORKER", "CHURN_CHECK", "CHURN_DRIVER", "CHURN_CONSOLE"];
  const oldEnv = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const commit = (message: string) => { git("commit", "--allow-empty", "-qm", message); return git("rev-parse", "HEAD"); };
  const refs = () => git("for-each-ref", "--format=%(refname) %(objectname)", "refs/tags");
  const run = (version: string, answers: string[], onPrompt?: (index: number) => void) => runCut(cutRelease, version, answers, onPrompt);
  try {
    for (const name of names) delete process.env[name];
    process.env.CHURN_STATE_DIR = state;
    process.env.CHURN_CONFIG_DIR = join(root, "config");
    process.env.HC_SESSION = "test-release-cut";
    mkdirSync(repo);
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    git("config", "commit.gpgsign", "false");
    git("config", "tag.gpgSign", "false");
    git("config", "tag.forceSignAnnotated", "false");
    const first = commit("baseline");
    mkdirSync(join(state, "releases"), { recursive: true });
    writeFileSync(join(state, "releases", "current.json"), JSON.stringify({ version: 1, source: repo,
      current: { id: "test", commit: first, takenAt: "now", schema: [] }, previous: null, backup: null }));
    process.chdir(repo);
    await run("v1.9.0", ["y"]);
    assert.equal(git("cat-file", "-t", "v1.9.0"), "tag");
    assert.match(git("for-each-ref", "--format=%(contents)", "refs/tags/v1.9.0"), /There is no earlier release range/);
    git("tag", "v1.10.0", first);
    const landed = commit("feature landed");
    const dbPath = join(state, "churn.sqlite");
    const db = openDb(dbPath);
    try {
      const insert = db.prepare(`INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at, merged_commit)
        VALUES (?, 't', ?, ?, ?, 'g', 'merged', 'branch', 'h', 'at', 'at', ?)`);
      const order = (slug: string, at: string, source = repo) => insert.run(`t/${slug}`, source, slug, slug, at);
      order("before", first); order("slice", landed); order("landing", landed); order("home", landed);
      order("other", landed, "/unrelated"); order("feature-only", landed);
      const feature = createRequest(db, { repo, text: "feature" });
      db.prepare("INSERT INTO features (request_id, repo, title, target, brief, created_at, landing_order_id) VALUES (?, ?, 'Feature title', 'feature', '{}', 'at', 't/landing')").run(feature, repo);
      db.prepare("INSERT INTO feature_slices (order_id, feature_id, slice_id) VALUES ('t/slice', ?, 's1')").run(feature);
      const unfinished = createRequest(db, { repo, text: "unfinished" });
      db.prepare("INSERT INTO features (request_id, repo, title, target, brief, created_at) VALUES (?, ?, 'Feature only', 'other', '{}', 'at')").run(unfinished, repo);
      db.prepare("INSERT INTO feature_slices (order_id, feature_id, slice_id) VALUES ('t/feature-only', ?, 's1')").run(unfinished);
      db.prepare("INSERT INTO home_patches (order_id, base_commit) VALUES ('t/home', 'base')").run();
      const adr = db.prepare("INSERT INTO adr_numbers VALUES (?, ?, 'decision', 'docs/adr', 'pattern', 'at')");
      adr.run("t/slice", 133); adr.run("t/landing", 132); adr.run("t/landing", 133);
    } finally { db.close(); }
    mkdirSync(join(state, "projects", "moved"), { recursive: true });
    copyFileSync(dbPath, join(state, "projects", "moved", "churn.sqlite"));
    const shared = openDb(dbPath);
    shared.prepare("UPDATE orders SET state = 'blocked' WHERE order_id = 't/landing'").run();
    shared.close();
    assert.deepEqual(releaseLandings(repo, first, landed), []);
    const restored = openDb(dbPath);
    restored.prepare("UPDATE orders SET state = 'merged' WHERE order_id = 't/landing'").run();
    restored.close();
    const unrelated = openDb(join(state, "projects", "unrelated", "churn.sqlite"));
    unrelated.exec("DROP TABLE restored_landing_metrics");
    unrelated.close();
    let moved = "";
    await run("v1.11.0", ["definition, database, output", "yes"], (index) => { if (index === 1) moved = commit("after prompt"); });
    assert.equal(git("rev-parse", "v1.11.0^{}"), landed);
    assert.notEqual(moved, landed);
    const notes = git("for-each-ref", "--format=%(contents)", "refs/tags/v1.11.0");
    assert.match(notes, /Changes since v1\.10\.0/);
    assert.match(notes, /1\. Feature title .*ADRs 132, 133/);
    assert.match(notes, /Compatibility:\n1\. definition, database, output/);
    for (const excluded of ["before", "slice (", "home", "other", "Feature only"]) assert.ok(!notes.includes(excluded), excluded);
    const unchanged = refs();
    await assert.rejects(run("v01.2.3", []), /invalid version/);
    await assert.rejects(run("v1.11.0", []), /already exists/);
    await assert.rejects(run("v1.10.1", []), /must be higher/);
    await run("v1.12.0", ["n"]);
    await run("v1.12.0", []);
    assert.equal(refs(), unchanged);
    writeFileSync(dbPath, "not a database");
    await assert.rejects(run("v1.12.0", []), /cannot read release history.*churn\.sqlite/);
    assert.equal(refs(), unchanged);
  } finally {
    process.chdir(oldCwd);
    for (const name of names) { if (oldEnv[name] === undefined) delete process.env[name]; else process.env[name] = oldEnv[name]; }
    rmSync(root, { recursive: true, force: true });
  }
});

test("first cut uses the executing checkout without selecting a runtime", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-first-cut-")));
  const repo = join(root, "source");
  const state = join(root, "state");
  const oldCwd = process.cwd();
  const names = ["CHURN_STATE_DIR", "CHURN_CONFIG_DIR", "HC_SESSION", "CHURN_WORKER", "CHURN_CHECK", "CHURN_DRIVER", "CHURN_CONSOLE"];
  const oldEnv = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  try {
    for (const name of names) delete process.env[name];
    Object.assign(process.env, { CHURN_STATE_DIR: state, CHURN_CONFIG_DIR: join(root, "config"), HC_SESSION: "test-first-cut" });
    mkdirSync(repo);
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    git("config", "commit.gpgsign", "false");
    git("config", "tag.gpgSign", "false");
    git("config", "tag.forceSignAnnotated", "false");
    git("commit", "--allow-empty", "-qm", "baseline");
    const target = git("rev-parse", "refs/heads/main");
    const source = fileURLToPath(new URL("../../../../", import.meta.url));
    mkdirSync(join(repo, "packages/cli"), { recursive: true });
    cpSync(join(source, "packages/cli/src"), join(repo, "packages/cli/src"), { recursive: true });
    writeFileSync(join(repo, "package.json"), '{"type":"module"}');
    symlinkSync(join(source, "node_modules"), join(repo, "node_modules"));
    process.chdir(repo);
    const selection = join(state, "releases", "current.json");
    assert.equal(existsSync(selection), false);
    const { cutRelease: bootstrap } = await import(pathToFileURL(join(repo, "packages/cli/src/release-cut.ts")).href);
    await runCut(bootstrap, "v1.0.0", ["y"]);
    assert.equal(git("cat-file", "-t", "refs/tags/v1.0.0"), "tag");
    assert.equal(git("rev-parse", "refs/tags/v1.0.0^{}"), target);
    assert.match(git("for-each-ref", "--format=%(contents)", "refs/tags/v1.0.0"), /There is no earlier release range/);
    assert.equal(existsSync(selection), false);
  } finally {
    process.chdir(oldCwd);
    for (const name of names) { if (oldEnv[name] === undefined) delete process.env[name]; else process.env[name] = oldEnv[name]; }
    rmSync(root, { recursive: true, force: true });
  }
});

test("reads annotated and lightweight tags reachable from a pinned commit", () => {
  const repo = mkdtempSync(join(tmpdir(), "churn-tags-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    git("config", "commit.gpgsign", "false");
    git("config", "tag.gpgSign", "false");
    git("config", "tag.forceSignAnnotated", "false");
    git("commit", "--allow-empty", "-qm", "first");
    const first = git("rev-parse", "HEAD");
    git("tag", "v1.0.0");
    git("tag", "-a", "v1.1.0", "-m", "release notes");
    git("commit", "--allow-empty", "-qm", "second");
    git("tag", "v2.0.0");
    const tags = releaseTags(repo, first);
    assert.deepEqual(tags.map(({ name, commit, annotation }) => [name, commit, annotation]), [
      ["v1.0.0", first, null], ["v1.1.0", first, "release notes"],
    ]);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
