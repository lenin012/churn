import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { parseArgs } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { statePaths } from "@churn/journal";
import { migrations, openDb } from "../../src/db.ts";
import { releaseTags, updateCandidate } from "../../src/release-tags.ts";
import { forward, update } from "../../src/release-update.ts";
import { parseReleaseIntake, readReleaseArgs } from "../../src/release-args.ts";
import { installedReleases, mainOf, readSelection, releasesDir, runtimeDir, schemaOf, writeSelection } from "../../src/release-state.ts";
import { recordVersion, rollBack, take } from "../../src/release-switch.ts";
import { enter, leave } from "../../src/release-guard.ts";

test("preview before update does not create a guard", (t) => {
  const top = mkdtempSync(join(tmpdir(), "release-preview-"));
  const argv = process.argv;
  t.after(() => { process.argv = argv; leave(); rmSync(top, { recursive: true, force: true }); });
  mkdirSync(releasesDir(top), { recursive: true });
  process.argv = [process.execPath, "churn", "--preview", "update"];
  enter(top);
  assert.equal(existsSync(join(releasesDir(top), "guard.lock")), false);
});

test("update candidates pin reachable stable tags and explicit commits", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "release-candidate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  git("config", "commit.gpgsign", "false");
  git("config", "tag.gpgSign", "false");
  git("config", "tag.forceSignAnnotated", "false");
  git("commit", "-q", "--allow-empty", "-m", "first");
  const first = git("rev-parse", "HEAD");
  await assert.rejects(updateCandidate(dir), /--commit <rev>/);
  git("tag", "-a", "v1.0.0", "-m", "Release notes");
  git("tag", "v2.0.0");
  git("commit", "-q", "--allow-empty", "-m", "tip");
  const tip = git("rev-parse", "HEAD");
  git("checkout", "-q", "-b", "side");
  git("commit", "-q", "--allow-empty", "-m", "side");
  git("tag", "v99.0.0");
  git("checkout", "-q", "main");
  assert.deepEqual(await updateCandidate(dir), { name: "v2.0.0", commit: first, annotation: null });
  assert.deepEqual(await updateCandidate(dir, "v1.0.0"), { name: "v1.0.0", commit: first, annotation: "Release notes" });
  assert.equal((await updateCandidate(dir, first)).name, "v2.0.0");
  assert.deepEqual(await updateCandidate(dir, tip), { name: "unversioned", commit: tip, annotation: null });
  const moved = await updateCandidate(dir, "v1.0.0", (source) => {
    const snapshot = releaseTags(source);
    git("tag", "-f", "-a", "v1.0.0", tip, "-m", "Moved notes");
    return snapshot;
  });
  assert.deepEqual(moved, { name: "v1.0.0", commit: first, annotation: "Release notes" });
  git("tag", "-f", "-a", "v1.0.0", first, "-m", "Release notes");

  const top = join(dir, "state");
  const before = { CHURN_STATE_DIR: process.env.CHURN_STATE_DIR, CHURN_CONFIG_DIR: process.env.CHURN_CONFIG_DIR, HC_SESSION: process.env.HC_SESSION };
  Object.assign(process.env, { CHURN_STATE_DIR: top, CHURN_CONFIG_DIR: join(dir, "config"), HC_SESSION: "release-candidate-test" });
  t.after(() => { for (const [key, value] of Object.entries(before)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  mkdirSync(releasesDir(top), { recursive: true });
  await writeSelection(top, { version: 1, source: dir, current: { id: "old", commit: tip, takenAt: "now", schema: [] }, previous: null, backup: null });
  const lines: string[] = [];
  const original = console.log;
  let prepared = "";
  let quiet = 0;
  let switched = 0;
  const ops = {
    assertQuiet() { quiet++; },
    async prepareRelease(_top: string, _source: string, commit: string) {
      prepared = commit;
      assert.match(lines.join("\n"), /Release notes/);
      return { id: "new", commit, schema: [] };
    },
    async take() { switched++; return undefined as never; },
  };
  console.log = (...args: unknown[]) => { lines.push(args.join(" ")); };
  try {
    await forward(top, "v1.0.0", true, ops);
    assert.equal(quiet, 0);
    assert.equal(prepared, "");
    assert.equal(switched, 0);
    assert.equal(readSelection(top)?.current.id, "old");
    const preview = lines.join("\n");
    lines.length = 0;
    const log = console.log;
    console.log = (...args: unknown[]) => {
      log(...args);
      if (String(args[0]).includes("Release notes")) git("tag", "-f", "v1.0.0", tip);
    };
    await forward(top, "v1.0.0", false, ops);
    assert.equal(lines.slice(0, 2).join("\n"), preview);
    assert.equal(prepared, first);
    lines.length = 0;
    await forward(top, tip, true, ops);
    const selectedPreview = lines.join("\n");
    lines.length = 0;
    await forward(top, tip, false, ops);
    assert.equal(lines[0], selectedPreview);
    assert.equal(lines[1], `already on ${tip}`);
  } finally {
    console.log = original;
  }
});

test("same-commit version is recorded once on the exact copy", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "release-version-"));
  const top = join(dir, "state");
  const before = { CHURN_STATE_DIR: process.env.CHURN_STATE_DIR, CHURN_CONFIG_DIR: process.env.CHURN_CONFIG_DIR, HC_SESSION: process.env.HC_SESSION, CHURN_CHECK: process.env.CHURN_CHECK, CHURN_DRIVER: process.env.CHURN_DRIVER };
  Object.assign(process.env, { CHURN_STATE_DIR: top, CHURN_CONFIG_DIR: join(dir, "config"), HC_SESSION: "release-version-test" });
  delete process.env.CHURN_CHECK;
  delete process.env.CHURN_DRIVER;
  t.after(() => { for (const [key, value] of Object.entries(before)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } rmSync(dir, { recursive: true, force: true }); });
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test"); git("config", "user.email", "test@example.com");
  git("config", "commit.gpgsign", "false");
  git("config", "tag.gpgSign", "false");
  git("config", "tag.forceSignAnnotated", "false");
  git("commit", "-q", "--allow-empty", "-m", "first");
  const commit = git("rev-parse", "HEAD");
  git("tag", "-a", "v1.0.0", "-m", "first notes");
  const current = { id: "current", commit, takenAt: "now", schema: ["schema"] };
  const other = { ...current, id: "other" };
  const selection = { version: 1 as const, source: dir, current, previous: other, backup: "backup", inventory: [current, other] };
  for (const id of ["current", "other"]) { const file = mainOf(runtimeDir(top, id)); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, "runtime"); }
  await writeSelection(top, selection);
  const shim = statePaths(process.env).churn;
  mkdirSync(dirname(shim), { recursive: true }); writeFileSync(shim, "shim");
  const file = join(releasesDir(top), "current.json");
  const bytes = readFileSync(file, "utf8");
  let calls = 0;
  const ops = { assertQuiet() { calls++; }, async prepareRelease() { calls++; throw new Error("prepare"); }, async take() { calls++; throw new Error("take"); } };
  let resumed = 0;
  const lines: string[] = []; const log = console.log;
  console.log = (...args: unknown[]) => { lines.push(args.join(" ")); };
  try {
    await forward(top, undefined, true, ops);
    assert.match(lines.join("\n"), /first notes/);
    assert.equal(readFileSync(file, "utf8"), bytes);
    await update({}, () => { resumed++; }, ops);
    assert.equal(resumed, 0);
    assert.deepEqual(readSelection(top), { ...selection, current: { ...current, version: "v1.0.0" }, inventory: [{ ...current, version: "v1.0.0" }, other] });
    assert.deepEqual(installedReleases(top).map(({ id, version }) => [id, version]), [["current", "v1.0.0"], ["other", undefined]]);
    await assert.rejects(recordVersion(top, selection, "v2.0.0"), /another update ran meanwhile/);
    git("tag", "v2.0.0");
    const recorded = readFileSync(file, "utf8");
    await forward(top, undefined, false, ops);
    assert.equal(readFileSync(file, "utf8"), recorded);
    assert.equal(readFileSync(shim, "utf8"), "shim");
    assert.equal(calls, 0);
    const legacy = { ...selection, inventory: undefined };
    await writeSelection(top, legacy);
    await recordVersion(top, readSelection(top)!, "v1.0.0");
    assert.equal(readSelection(top)?.inventory, undefined);
  } finally { console.log = log; }
});

test("plain update refuses older and diverged highest tags without fallback", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "release-ancestry-")); const top = join(dir, "state");
  const before = { CHURN_STATE_DIR: process.env.CHURN_STATE_DIR, CHURN_CONFIG_DIR: process.env.CHURN_CONFIG_DIR, HC_SESSION: process.env.HC_SESSION, CHURN_CHECK: process.env.CHURN_CHECK, CHURN_DRIVER: process.env.CHURN_DRIVER };
  Object.assign(process.env, { CHURN_STATE_DIR: top, CHURN_CONFIG_DIR: join(dir, "config"), HC_SESSION: "release-ancestry-test" });
  delete process.env.CHURN_CHECK;
  delete process.env.CHURN_DRIVER;
  t.after(() => { for (const [key, value] of Object.entries(before)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } rmSync(dir, { recursive: true, force: true }); });
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main"); git("config", "user.name", "Test"); git("config", "user.email", "test@example.com");
  git("config", "commit.gpgsign", "false");
  git("config", "tag.gpgSign", "false");
  git("config", "tag.forceSignAnnotated", "false");
  git("commit", "-q", "--allow-empty", "-m", "base"); const base = git("rev-parse", "HEAD"); git("tag", "v9.0.0");
  git("commit", "-q", "--allow-empty", "-m", "selected"); const selected = git("rev-parse", "HEAD");
  git("commit", "-q", "--allow-empty", "-m", "descendant"); const descendant = git("rev-parse", "HEAD"); git("tag", "v1.0.0");
  mkdirSync(releasesDir(top), { recursive: true });
  await writeSelection(top, { version: 1, source: dir, current: { id: "old", commit: selected, takenAt: "now", schema: [] }, previous: null, backup: null });
  const file = join(releasesDir(top), "current.json"); const bytes = readFileSync(file, "utf8");
  let calls = 0; let prepared = ""; const taken: { id: string; commit: string; schema: string[]; version?: string }[] = [];
  const ops = { assertQuiet() { calls++; }, async prepareRelease(_top: string, _source: string, commit: string) { calls++; prepared = commit; return { id: "new", commit, schema: [] }; }, async take(_top: string, candidate: { id: string; commit: string; schema: string[]; version?: string }) { calls++; taken.push(candidate); return undefined as never; } };
  const lines: string[] = []; const log = console.log; console.log = (...args: unknown[]) => { lines.push(args.join(" ")); };
  try {
    let resumed = 0; await update({}, () => { resumed++; }, ops);
    assert.equal(resumed, 0); assert.match(lines.join("\n"), /ahead of the newest version/);
    assert.equal(readFileSync(file, "utf8"), bytes); assert.equal(calls, 0);
    git("checkout", "-q", "-b", "side", base); git("commit", "-q", "--allow-empty", "-m", "side");
    const side = git("rev-parse", "HEAD"); git("tag", "-f", "v9.0.0", side); git("tag", "-f", "v1.0.0", selected);
    git("checkout", "-q", "main"); git("merge", "-q", "--no-ff", "side", "-m", "merge");
    lines.length = 0;
    await forward(top, undefined, true, ops);
    assert.equal(lines.join("\n"), `candidate v9.0.0 ${side}`);
    assert.equal(readFileSync(file, "utf8"), bytes); assert.equal(calls, 0);
    await assert.rejects(forward(top, undefined, false, ops), /diverged.*--commit/);
    assert.equal(readFileSync(file, "utf8"), bytes); assert.equal(calls, 0);
    await writeSelection(top, { version: 1, source: dir, current: { id: "old", commit: "f".repeat(40), takenAt: "now", schema: [] }, previous: null, backup: null });
    const missingBytes = readFileSync(file, "utf8");
    await assert.rejects(forward(top, undefined, false, ops), (error: Error & { status?: number }) => {
      assert.equal(error.status, 128);
      assert.match(error.message, /merge-base --is-ancestor/);
      return true;
    });
    assert.equal(readFileSync(file, "utf8"), missingBytes); assert.equal(calls, 0);
    await writeSelection(top, JSON.parse(bytes));
    await forward(top, base, false, ops); assert.equal(prepared, base);
    assert.deepEqual(taken[0], { id: "new", commit: base, schema: [] });
    git("tag", "-f", "v9.0.0", descendant);
    await forward(top, undefined, false, ops); assert.equal(prepared, descendant);
    assert.deepEqual(taken[1], { id: "new", commit: descendant, schema: [], version: "v9.0.0" });
    await update({ commit: selected }, () => { resumed++; }, ops);
    assert.equal(resumed, 0);
    await update({ commit: selected }, () => { resumed++; }, ops);
    assert.equal(resumed, 1);
  } finally { console.log = log; }
});

test("first update resolves its source from the executing checkout", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "release-bootstrap-")); const top = join(dir, "state"); const cwd = process.cwd();
  const before = { CHURN_STATE_DIR: process.env.CHURN_STATE_DIR, CHURN_CONFIG_DIR: process.env.CHURN_CONFIG_DIR, HC_SESSION: process.env.HC_SESSION };
  Object.assign(process.env, { CHURN_STATE_DIR: top, CHURN_CONFIG_DIR: join(dir, "config"), HC_SESSION: "release-bootstrap-test" });
  t.after(() => { process.chdir(cwd); for (const [key, value] of Object.entries(before)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } rmSync(dir, { recursive: true, force: true }); });
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main"); git("config", "user.name", "Test"); git("config", "user.email", "test@example.com");
  git("config", "commit.gpgsign", "false");
  git("config", "tag.gpgSign", "false");
  git("config", "tag.forceSignAnnotated", "false");
  git("commit", "-q", "--allow-empty", "-m", "first"); const commit = git("rev-parse", "HEAD"); git("tag", "v1.0.0");
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  mkdirSync(join(dir, "packages/cli"), { recursive: true }); cpSync(join(root, "packages/cli/src"), join(dir, "packages/cli/src"), { recursive: true });
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  process.chdir(dir);
  const { forward: bootstrap } = await import(pathToFileURL(join(dir, "packages/cli/src/release-update.ts")).href);
  let took = "";
  await bootstrap(top, undefined, false, { assertQuiet() {}, async prepareRelease(_top: string, source: string, found: string) { assert.equal(source, realpathSync(dir)); assert.equal(found, commit); return { id: "new", commit: found, schema: [] }; }, async take(_top: string, candidate: { version?: string }) { took = candidate.version ?? ""; return undefined as never; } });
  assert.equal(took, "v1.0.0");
});

test("selected copies survive switches and rollback restores only incompatible databases", async (t) => {
  const top = mkdtempSync(join(tmpdir(), "release-inventory-"));
  const before = { CHURN_STATE_DIR: process.env.CHURN_STATE_DIR, CHURN_CONFIG_DIR: process.env.CHURN_CONFIG_DIR, HC_SESSION: process.env.HC_SESSION };
  Object.assign(process.env, { CHURN_STATE_DIR: top, CHURN_CONFIG_DIR: join(top, "config"), HC_SESSION: "release-inventory-test" });
  t.after(() => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    rmSync(top, { recursive: true, force: true });
  });
  const schema = schemaOf(migrations);
  const paths = ["p", "q"].map((project) => statePaths(process.env, project).db);
  for (const path of paths) {
    const db = openDb(path);
    db.exec(`UPDATE schema_version SET version = ${schema.length - 1}; CREATE TABLE notes (text TEXT); INSERT INTO notes VALUES ('before')`);
    db.close();
  }
  const install = (id: string) => {
    const file = mainOf(runtimeDir(top, id));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "");
  };
  for (const id of ["legacy", "old", "same", "failed"]) install(id);
  mkdirSync(join(releasesDir(top), "logs-only", "logs"), { recursive: true });
  const old = { id: "old", commit: "same-commit", schema: schema.slice(0, -1), version: "v1.0.0", takenAt: "earlier" };
  mkdirSync(releasesDir(top), { recursive: true });
  const legacy = { id: "legacy", commit: "older", schema: old.schema, takenAt: "before" };
  await writeSelection(top, { version: 1, source: "/missing/source", current: old, previous: legacy, backup: null });
  assert.deepEqual(installedReleases(top).map(({ id, current, version }) => [id, current, version]),
    [["legacy", false, undefined], ["old", true, "v1.0.0"]]);
  const selected = await take(top, { id: "same", commit: old.commit, schema, version: "v2.0.0" }, "/missing/source", readSelection(top));
  await assert.rejects(take(top, { id: "failed", commit: "failed", schema: [] }, "/missing/source", selected), /cannot open/);
  assert.deepEqual(installedReleases(top).map(({ id, current }) => [id, current]), [["legacy", false], ["old", false], ["same", true]]);
  const sql = (path: string, query: string) => {
    const db = new DatabaseSync(path);
    try { db.exec(query); } finally { db.close(); }
  };
  for (const path of paths) sql(path, "INSERT INTO notes VALUES ('after')");
  sql(paths[0]!, `UPDATE schema_version SET version = ${schema.length}`);
  const contents = (path: string) => {
    const db = new DatabaseSync(path);
    try { return db.prepare("SELECT text FROM notes ORDER BY rowid").all().map((row) => row.text); } finally { db.close(); }
  };
  const selectionBefore = JSON.stringify(readSelection(top));
  await assert.rejects(rollBack(top, selected), /--restore-backup/);
  assert.equal(JSON.stringify(readSelection(top)), selectionBefore);
  assert.deepEqual(paths.map(contents), [["before", "after"], ["before", "after"]]);
  const lines: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]) => { lines.push(args.join(" ")); };
  try { await rollBack(top, selected, { restore: true }); } finally { console.log = log; }
  assert.match(lines.join("\n"), /discard newer records/);
  assert.deepEqual(paths.map(contents), [["before"], ["before", "after"]]);
  assert.deepEqual(installedReleases(top).map(({ id, current, version }) => [id, current, version]),
    [["legacy", false, undefined], ["same", false, "v2.0.0"], ["old", true, "v1.0.0"]]);
  rmSync(runtimeDir(top, "same"), { recursive: true });
  assert.equal(existsSync(runtimeDir(top, "same")), false);
  assert.deepEqual(installedReleases(top).map(({ id }) => id), ["legacy", "old"]);
  assert.ok(readFileSync(join(releasesDir(top), "current.json"), "utf8").includes('"inventory"'));
  const shim = statePaths(process.env).churn;
  rmSync(shim, { force: true });
  mkdirSync(shim);
  await assert.rejects(take(top, { id: "failed", commit: "new", schema }, "/missing/source", readSelection(top)));
  assert.equal(readSelection(top)?.current.id, "failed");
  assert.equal(installedReleases(top).find(({ id }) => id === "failed")?.current, true);
});

test("malformed release cuts are reserved", () => {
  for (const positionals of [["release", "cut"], ["release", "cut", "v1.0.0", "extra"], ["release", "cut", " "]]) {
    assert.throws(() => readReleaseArgs(positionals, {}), /^Error: usage: churn release cut <version>$/);
  }
  assert.throws(() => readReleaseArgs(["release", "cut", "v1.0.0"], { yes: true }), /usage: churn release cut <version>/);
  const args = ["release", "--yes", "cut", "v1.0.0", "extra", "--unknown"];
  assert.throws(() => parseReleaseIntake((strict) => parseArgs({ args, strict, allowPositionals: true, options: { yes: { type: "boolean" } } })), /^Error: usage: churn release cut <version>$/);
});

test("release routes and preview option rules", () => {
  assert.deepEqual(readReleaseArgs(["release", "cut", "v1.0.0"], {}), { kind: "cut", version: "v1.0.0" });
  assert.deepEqual(readReleaseArgs(["release", "factory/cut"], {}), { kind: "release", order: "factory/cut" });
  assert.deepEqual(readReleaseArgs(["releases"], {}), { kind: "releases" });
  assert.deepEqual(readReleaseArgs(["update"], { preview: true }), { kind: "update", options: {
    commit: undefined, rollback: undefined, restoreBackup: undefined, preview: true,
  } });
  assert.deepEqual(readReleaseArgs(["update"], { preview: true, commit: "abc" }), { kind: "update", options: {
    commit: "abc", rollback: undefined, restoreBackup: undefined, preview: true,
  } });
  assert.equal(readReleaseArgs(["update"], { preview: true, rollback: true }), undefined);
  assert.equal(readReleaseArgs(["update"], { preview: true, "restore-backup": true }), undefined);
});
