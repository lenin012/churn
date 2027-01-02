import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  addDriverNote, copyRecords, dropRecords, feedbackNote, feedbackNotesOf, feedbackRepos, migrations, openDb, putRunNote,
} from "../../src/db.ts";
import { openLegacyDb } from "../legacy-db.ts";

const root = mkdtempSync(join(tmpdir(), "churn-feedback-"));
after(() => rmSync(root, { recursive: true, force: true }));

let dbs = 0;
const freshDb = () => openDb(join(root, `${++dbs}.sqlite`));

test("a migrated store keeps worker feedback", () => {
  const path = join(root, "legacy.sqlite");
  const old = openLegacyDb(path, migrations.findIndex((migration) => migration.includes("CREATE TABLE feedback_notes")));
  old.exec(
    `INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
       VALUES ('o', 't', '/repo', 's', 's', 'g', 'merged', 'b', 'h', 'at', 'at');
     INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
       VALUES ('o#1', 'o', 1, 'implementer', 'b', 'passed', '[]', 'at', 'at');
     INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at, feedback)
       VALUES ('a', 'o', 'o#1', 1, '/run', 'reported', 1, 'at', 'WISH: kept');`,
  );
  old.close();

  const db = openDb(path);
  assert.equal(db.prepare("SELECT feedback FROM attempts WHERE attempt_id = 'a'").get()!.feedback, "WISH: kept");
  assert.deepEqual(feedbackNotesOf(db, "/repo"), []);
  db.close();
});

test("a note is bounded by code points", () => {
  const text = `WISH: ${"𝔸".repeat(700)}`;
  const note = feedbackNote(text);
  assert.equal(Array.from(note).length, 600);
  assert.equal(note, `WISH: ${"𝔸".repeat(594)}`);
});

test("unknown and blank labels are ignored", () => {
  assert.equal(
    feedbackNote("WISH: first\nNOTE: no\nBLOCKED_BY:   \nWISH: last\nBLOCKED_BY: lock\nWORKED_AROUND:"),
    "BLOCKED_BY: lock\nWISH: last",
  );
});

test("only the same run's note is replaced", () => {
  const db = freshDb();
  putRunNote(db, { role: "curator", repo: "/repo", runId: "one", requestId: "r", text: "WISH: first" });
  const [first] = feedbackNotesOf(db, "/repo");
  putRunNote(db, { role: "curator", repo: "/repo", runId: "two", text: "WISH: other run" });
  putRunNote(db, { role: "lead", repo: "/repo", runId: "one", text: "WISH: other role" });
  putRunNote(db, { role: "curator", repo: "/other", runId: "one", text: "WISH: other repo" });
  addDriverNote(db, { repo: "/repo", runId: "one", orderId: "o", text: "WISH: driver" });
  addDriverNote(db, { repo: "/repo", runId: "one", orderId: "o", text: "WISH: driver" });
  putRunNote(db, { role: "curator", repo: "/repo", runId: "one", requestId: "r", text: "WISH: second" });

  const notes = feedbackNotesOf(db, "/repo");
  assert.deepEqual(notes.map(({ role, runId, note }) => [role, runId, note]), [
    ["curator", "one", "WISH: second"], ["curator", "two", "WISH: other run"], ["lead", "one", "WISH: other role"],
    ["driver", "one", "WISH: driver"], ["driver", "one", "WISH: driver"],
  ]);
  assert.equal(notes[0]!.noteId, first!.noteId);
  assert.deepEqual([notes[0]!.requestId, notes[0]!.orderId], ["r", null]);
  assert.equal(feedbackNotesOf(db, "/other")[0]!.note, "WISH: other repo");
  assert.deepEqual(feedbackRepos(db).sort(), ["/other", "/repo"]);
  db.close();
});

test("a text without a recognized value writes nothing and keeps the earlier note", () => {
  const db = freshDb();
  const run = { role: "foreman", repo: "/repo", runId: "one" } as const;
  assert.throws(() => addDriverNote(db, { repo: "/repo", runId: "one", text: "all fine" }), /no feedback was recorded/);
  assert.deepEqual(feedbackNotesOf(db, "/repo"), []);
  putRunNote(db, { ...run, text: "WISH: kept" });
  const before = feedbackNotesOf(db, "/repo");
  assert.throws(() => putRunNote(db, { ...run, text: "WISH:\nnothing" }), /no feedback was recorded/);
  assert.deepEqual(feedbackNotesOf(db, "/repo"), before);
  db.close();
});

test("a note cannot name both an order and a request", () => {
  const db = freshDb();
  assert.throws(
    () => addDriverNote(db, { repo: "/repo", runId: "one", orderId: "o", requestId: "r", text: "WISH: x" }),
    /CHECK constraint failed/,
  );
  assert.deepEqual(feedbackNotesOf(db, "/repo"), []);
  db.close();
});

test("a move copies and drops only the selected project's notes", () => {
  const from = freshDb();
  const to = freshDb();
  addDriverNote(from, { repo: "/repo", runId: "d", text: "WISH: driver" });
  putRunNote(from, { role: "lead", repo: "/repo", runId: "l", text: "WISH: lead" });
  addDriverNote(from, { repo: "/other", runId: "d", text: "WISH: stays" });
  addDriverNote(to, { repo: "/other", runId: "t", text: "WISH: target" });
  const moved = feedbackNotesOf(from, "/repo");
  const target = feedbackNotesOf(to, "/other");

  for (let copy = 0; copy < 2; copy++) copyRecords(from, to, [], (path) => path, "/repo");
  assert.deepEqual(feedbackNotesOf(to, "/repo"), moved);
  assert.deepEqual(feedbackNotesOf(to, "/other"), target);

  dropRecords(from, [], "/repo");
  assert.deepEqual(feedbackNotesOf(from, "/repo"), []);
  assert.equal(feedbackNotesOf(from, "/other").length, 1);
  from.close();
  to.close();
});
