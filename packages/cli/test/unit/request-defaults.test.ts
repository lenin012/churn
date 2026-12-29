// How a request's opt-in to curator defaults, and the defaults taken for it, are stored (ADR 0097).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { requestList } from "../../src/curate.ts";
import {
  addAnswer, createRequest, finishRequest, migrations, openDb, requestById, requestRows, storeTakenDefaults,
  takenDefaults,
} from "../../src/db.ts";
import type { TakenDefault } from "../../src/draft.ts";

const root = mkdtempSync(join(tmpdir(), "churn-defaults-"));
after(() => rmSync(root, { recursive: true, force: true }));

const taken: TakenDefault[] = [
  { field: "scope", question: "Which file?", kind: "placement", default: "a", options: ["a", "b"], at: "at" },
];

test("a database from before the opt-in gives a request none, and no taken defaults", () => {
  const path = join(root, "before.sqlite");
  const version = migrations.findIndex((migration) => migration.includes("ADD COLUMN assume_defaults"));
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE schema_version (version INTEGER NOT NULL)");
  for (const migration of migrations.slice(0, version)) old.exec(migration);
  old.prepare("INSERT INTO schema_version VALUES (?)").run(version);
  old.exec(`INSERT INTO requests (request_id, repo, text, state, runner_pid, created_at, updated_at)
    VALUES ('r', '/repo', 'x', 'asked', 1, 'at', 'at')`);
  old.close();

  const db = openDb(path);
  assert.equal(requestById(db, "r").assumeDefaults, false);
  assert.deepEqual(takenDefaults(db, "r"), []);
  db.close();
});

test("the list shows the opt-in of each request as a boolean", () => {
  const db = openDb(join(root, "list.sqlite"));
  const plain = createRequest(db, { repo: "/repo", text: "x" });
  const opted = createRequest(db, { repo: "/repo", text: "y", assumeDefaults: true });
  const listed = Object.fromEntries(requestList(requestRows(db)).map((row) => [row.request, row.assumeDefaults]));
  assert.deepEqual(listed, { [plain]: false, [opted]: true });
  assert.equal(requestById(db, opted).assumeDefaults, true);
  db.close();
});

test("taken defaults survive a reopen and an answer, and are not listed", () => {
  const path = join(root, "reopen.sqlite");
  const first = openDb(path);
  const id = createRequest(first, { repo: "/repo", text: "x", assumeDefaults: true });
  storeTakenDefaults(first, id, taken);
  finishRequest(first, id, { kind: "questions", questions: [] });
  first.close();

  const db = openDb(path);
  addAnswer(db, id, "yes");
  assert.deepEqual(takenDefaults(db, id), taken);
  const [row] = requestList(requestRows(db));
  assert.ok(!JSON.stringify(row).includes("Which file?"));
  db.close();
});
