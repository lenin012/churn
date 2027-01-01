import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { updateCandidate } from "../../src/release-tags.ts";
import { forward, update } from "../../src/release-update.ts";
import { releasesDir, writeSelection } from "../../src/release-state.ts";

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

  const top = join(dir, "state");
  mkdirSync(releasesDir(top), { recursive: true });
  await writeSelection(top, { version: 1, source: dir, current: { id: "old", commit: tip, takenAt: "now", schema: [] }, previous: null, backup: null });
  const lines: string[] = [];
  const original = console.log;
  let prepared = "";
  const ops = {
    assertQuiet() {},
    async prepareRelease(_top: string, _source: string, commit: string) {
      prepared = commit;
      assert.match(lines.join("\n"), /Release notes/);
      return { id: "new", commit, schema: [] };
    },
    async take() { return undefined as never; },
  };
  console.log = (...args: unknown[]) => { lines.push(args.join(" ")); };
  try {
    await forward(top, "v1.0.0", true, ops);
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
