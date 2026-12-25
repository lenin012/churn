import assert from "node:assert/strict";
import { chmod, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import type { FactoryDefinition } from "@sf/contracts";
import { ensureToken, readDefinition, readResult, saveDefinition, statePaths, writeFileAtomic } from "../src/index.ts";
import { temporaryState } from "./state.ts";

const mode = async (path: string) => (await stat(path)).mode & 0o777;

test("paths follow the state directory layout", () => {
  const paths = statePaths({ SF_STATE_DIR: "/s" });
  assert.equal(paths.brief("sf-12/implement/2"), "/s/items/sf-12/runs/implement-2/brief.md");
  assert.equal(paths.checkLog("sf-12/checks/3/test"), "/s/items/sf-12/checks/3-test.log");
  assert.equal(paths.events("sf-12"), "/s/items/sf-12/events.jsonl");
  assert.equal(statePaths({ HOME: "/h" }).root, "/h/.local/state/software-factories");
});

test("a write replaces the file by rename, in 0700 directories", async (t) => {
  const paths = await temporaryState(t);
  const path = join(paths.item("sf-1"), "file");
  await writeFileAtomic(path, "one");
  const before = (await stat(path)).ino;
  await writeFileAtomic(path, "two");
  assert.equal(await readFile(path, "utf8"), "two");
  assert.notEqual((await stat(path)).ino, before);
  assert.deepEqual(await readdir(dirname(path)), ["file"]);
  for (const directory of [paths.root, join(paths.root, "items"), paths.item("sf-1")]) assert.equal(await mode(directory), 0o700);
});

test("the token is 0600 and survives a restart", async (t) => {
  const paths = await temporaryState(t);
  const token = await ensureToken(paths);
  assert.match(token, /^[\w-]{43}$/);
  assert.equal(await mode(paths.token), 0o600);
  assert.equal(await mode(paths.root), 0o700);
  await chmod(paths.token, 0o644);
  assert.equal(await ensureToken(paths), token);
  assert.equal(await mode(paths.token), 0o600);
});

test("an applied definition is read back and never changed", async (t) => {
  const paths = await temporaryState(t);
  const definition = { id: "sf", name: "first" } as FactoryDefinition;
  await saveDefinition(paths, "abc", definition);
  await saveDefinition(paths, "abc", { ...definition, name: "second" });
  assert.deepEqual(await readDefinition(paths, "abc"), definition);
  await assert.rejects(readDefinition(paths, "missing"), { code: "ENOENT" });
});

test("readResult accepts only a well-formed report for the run", async (t) => {
  const paths = await temporaryState(t);
  const runId = "sf-1/implement/1";
  assert.equal(await readResult(paths, runId), undefined);
  const report = { runId, outcome: "done", text: "ok", reportedAt: "2026-01-01T00:00:00Z" };
  await writeFileAtomic(paths.result(runId), JSON.stringify(report));
  assert.deepEqual(await readResult(paths, runId), { outcome: "done", text: "ok" });
  for (const bad of ["{", "null", JSON.stringify({ ...report, runId: "sf-1/implement/2" }), JSON.stringify({ ...report, text: 1 })]) {
    await writeFile(paths.result(runId), bad);
    assert.equal(await readResult(paths, runId), undefined, bad);
  }
});
