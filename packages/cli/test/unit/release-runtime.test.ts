import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { statePaths } from "@churn/journal";
import { migrations, openDb } from "../../src/db.ts";
import { releaseTags, updateCandidate } from "../../src/release-tags.ts";
import { forward, update } from "../../src/release-update.ts";
import { installedReleases, mainOf, readSelection, releasesDir, runtimeDir, schemaOf, writeSelection } from "../../src/release-state.ts";
import { rollBack, take } from "../../src/release-switch.ts";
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

test("preview refuses rollback and restore combinations", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "release-flags-"));
  const before = { CHURN_STATE_DIR: process.env.CHURN_STATE_DIR, CHURN_CONFIG_DIR: process.env.CHURN_CONFIG_DIR, HC_SESSION: process.env.HC_SESSION,
    CHURN_CHECK: process.env.CHURN_CHECK, CHURN_WORKER: process.env.CHURN_WORKER, CHURN_DRIVER: process.env.CHURN_DRIVER, CHURN_CONSOLE: process.env.CHURN_CONSOLE };
  Object.assign(process.env, { CHURN_STATE_DIR: join(dir, "state"), CHURN_CONFIG_DIR: join(dir, "config"), HC_SESSION: "release-test" });
  for (const name of ["CHURN_CHECK", "CHURN_WORKER", "CHURN_DRIVER", "CHURN_CONSOLE"]) delete process.env[name];
  t.after(() => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  await assert.rejects(update({ preview: true, rollback: true }), /--preview cannot/);
  await assert.rejects(update({ preview: true, restoreBackup: true }), /--preview cannot/);
});
