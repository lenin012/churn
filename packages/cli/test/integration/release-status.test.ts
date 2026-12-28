// The roster and the dashboard show which release is selected, and how far the source has moved on. They only read.
import { git, root } from "../env.ts";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { statePaths } from "@churn/journal";
import { readFloor } from "../../src/dashboard-data.ts";
import { openDb } from "../../src/db.ts";
import { releasesDir, selectionFile, writeSelection } from "../../src/release-state.ts";
import { rosterOf } from "../../src/roster.ts";
import { show } from "../dashboard-dom.ts";
import { commit } from "../release-env.ts";

const NOW = Date.parse("2026-01-02T12:00:00Z");
const top = statePaths(process.env).top;
const source = join(root, "source");
mkdirSync(source);
git(source, "init", "-q", "-b", "main");
git(source, "config", "user.name", "test");
git(source, "config", "user.email", "test@example.invalid");
git(source, "config", "commit.gpgsign", "false");
const taken = commit(source);
const takenAt = new Date(NOW - 3 * 3_600_000).toISOString();

const release = async () => (await rosterOf([], top)).release;

test("only a pinned installation has a release in its roster", async () => {
  assert.deepEqual(await rosterOf([], top), { repos: [] });
  mkdirSync(releasesDir(top), { recursive: true });
  const current = { id: "r", commit: taken, takenAt, schema: [] };
  await writeSelection(top, { version: 1, source, current, previous: null, backup: null });
  assert.deepEqual(await rosterOf([], top), { repos: [], release: { commit: taken, takenAt, ahead: 0 } });
});

test("ahead grows with the default branch, and is unknown without the source", async () => {
  commit(source);
  assert.equal((await release())!.ahead, 1);
  commit(source);
  assert.equal((await release())!.ahead, 2);

  const away = join(root, "away");
  renameSync(source, away);
  try {
    assert.deepEqual(await release(), { commit: taken, takenAt, ahead: null });
  } finally {
    renameSync(away, source);
  }
});

test("the page draws what the snapshot says, and reading it changes nothing", async () => {
  openDb(statePaths(process.env).db).close();
  const state = () => [selectionFile(top), statePaths(process.env).db, join(source, ".git/config")]
    .map((file) => readFileSync(file).toString("base64"));
  const before = state();
  const snapshot = await readFloor(new Date(NOW));
  assert.deepEqual(state(), before);
  assert.deepEqual(snapshot.release, await release());

  const section = async (shown: object) => {
    const { floor } = await show(shown, NOW);
    return floor.tags("section").find((node) => node.tags("h2")[0]!.textContent === "Runtime release");
  };
  const drawn = (await section(snapshot))!;
  assert.deepEqual(drawn.tags("p").map((node) => node.textContent),
    [`${taken.slice(0, 7)} taken 3 h ago`, "2 commits ahead of the default branch"]);
  assert.deepEqual([...drawn.tags("a"), ...drawn.tags("button")], []);

  const unknown = (await section({ ...snapshot, release: { ...snapshot.release!, ahead: null } }))!;
  assert.match(unknown.textContent, /commits ahead unknown/);
  const { release: _, ...unpinned } = snapshot;
  assert.equal(await section(unpinned), undefined);
});
