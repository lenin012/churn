import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { detailRequest } from "../../src/curate.ts";
import {
  addAnswer, createRequest, finishRequest, migrations, openDb, requestEntries, requestRows,
} from "../../src/db.ts";
import { openLegacyDb } from "../legacy-db.ts";

const root = mkdtempSync(join(tmpdir(), "churn-carrier-"));
after(() => rmSync(root, { recursive: true, force: true }));

const questions = [{ field: "title", question: "Which?", options: ["a", "b"], blocks: true }];

test("a database from before the carrier gives its requests and answers none", () => {
  const path = join(root, "legacy.sqlite");
  const old = openLegacyDb(path, migrations.findIndex((migration) => migration.includes("carried_by")));
  old.prepare(
    `INSERT INTO requests (request_id, repo, text, state, runner_pid, created_at, updated_at)
     VALUES ('r', '/repo', 'old', 'asked', 1, 'created', 'updated')`,
  ).run();
  old.prepare("INSERT INTO request_entries (request_id, kind, body, at) VALUES ('r', 'answer', ?, 'at')")
    .run(JSON.stringify({ text: "43" }));
  old.close();

  const db = openDb(path);
  const [row] = requestRows(db);
  assert.equal("carriedBy" in row!, false);
  assert.equal("carriedBy" in row!.entries[0]!, false);
  assert.equal("carriedBy" in detailRequest(row!), false);
  db.close();
});

test("a carrier is stored only when given", () => {
  const db = openDb(join(root, "churn.sqlite"));
  const plain = createRequest(db, { repo: "/repo", text: "plain" });
  const carried = createRequest(db, { repo: "/repo", text: "carried", origin: "external", carriedBy: "driver" });
  for (const id of [plain, carried]) finishRequest(db, id, { kind: "questions", questions });
  addAnswer(db, plain, "a");
  addAnswer(db, carried, "b", undefined, "driver");

  const rows = requestRows(db);
  const of = (id: string) => rows.find((row) => row.requestId === id)!;
  assert.equal("carriedBy" in of(plain), false);
  assert.equal("carriedBy" in detailRequest(of(plain)), false);
  assert.equal(of(carried).carriedBy, "driver");
  assert.equal(detailRequest(of(carried)).carriedBy, "driver");
  assert.deepEqual([of(plain).origin, of(carried).origin], ["owner", "external"]);

  const answerOf = (id: string) => requestEntries(db, id).find((entry) => entry.kind === "answer")!;
  assert.equal("carriedBy" in answerOf(plain), false);
  assert.equal(answerOf(carried).carriedBy, "driver");
  assert.equal("delegated" in answerOf(plain) || "delegated" in answerOf(carried), false);
  db.close();
});
