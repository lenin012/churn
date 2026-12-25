import assert from "node:assert/strict";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { readResult, statePaths, writeFileAtomic } from "../src/index.ts";
import { temporaryState } from "./state.ts";

const mode = async (path: string) => (await stat(path)).mode & 0o777;

test("paths follow the state directory layout", () => {
  const paths = statePaths({ SF_STATE_DIR: "/s" });
  assert.equal(paths.attempt("health/implementer/2"), "/s/orders/health/attempts/implementer-2");
  assert.equal(paths.sf, "/s/bin/sf");
  assert.equal(statePaths({ HOME: "/h" }).root, "/h/.local/state/software-factories");
});

test("a write replaces the file by rename, in 0700 directories", async (t) => {
  const paths = await temporaryState(t);
  const path = join(paths.root, "a", "file");
  await writeFileAtomic(path, "one");
  const before = (await stat(path)).ino;
  await writeFileAtomic(path, "two");
  assert.equal(await readFile(path, "utf8"), "two");
  assert.notEqual((await stat(path)).ino, before);
  assert.deepEqual(await readdir(dirname(path)), ["file"]);
  for (const directory of [paths.root, dirname(path)]) assert.equal(await mode(directory), 0o700);
});

test("readResult accepts only a well-formed report for the run", async (t) => {
  const runDir = (await temporaryState(t)).attempt("o/r/1");
  const runId = "o/r/1";
  assert.equal(await readResult(runDir, runId), undefined);
  const report = { runId, outcome: "done", text: "ok", reportedAt: "2026-01-01T00:00:00Z" };
  await writeFileAtomic(join(runDir, "result.json"), JSON.stringify(report));
  assert.deepEqual(await readResult(runDir, runId), { outcome: "done", text: "ok" });
  for (const bad of ["{", "null", JSON.stringify({ ...report, runId: "o/r/2" }), JSON.stringify({ ...report, text: 1 })]) {
    await writeFile(join(runDir, "result.json"), bad);
    assert.equal(await readResult(runDir, runId), undefined, bad);
  }
});
