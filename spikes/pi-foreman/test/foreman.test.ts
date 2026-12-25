import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDb } from "../db.ts";
import foreman from "../foreman.ts";

function load() {
  const home = mkdtempSync(join(tmpdir(), "foreman-"));
  process.env.FOREMAN_HOME = home;
  const db = openDb(home);
  db.prepare("INSERT INTO orders (id, goal) VALUES ('W1', 'g')").run();
  const tools: Record<string, (id: string, args: object) => Promise<{ content: { text: string }[] }>> = {};
  foreman({
    registerTool: (t: { name: string; execute: never }) => (tools[t.name] = t.execute),
    on: () => {},
  } as never);
  return { home, db, tools };
}

test("start_attempt writes one row and one line per call id", async () => {
  const { home, db, tools } = load();
  const args = { order: "W1", role: "implementer", task: "t" };
  await tools.start_attempt("c1", args);
  await tools.start_attempt("c1", args);
  assert.equal(db.prepare("SELECT count(*) AS n FROM attempts").get()?.n, 1);
  assert.equal(readFileSync(join(home, "effects.log"), "utf8"), "start W1 implementer c1\n");
});

test("merge refuses until every required proof passed", async () => {
  const { db, tools } = load();
  const merge = async () => (await tools.merge("c", { order: "W1" })).content[0].text;
  assert.match(await merge(), /no required proofs/);
  db.exec("INSERT INTO proofs VALUES ('W1', 'test', 1), ('W1', 'review', NULL)");
  assert.match(await merge(), /not passed: review/);
  db.exec("UPDATE proofs SET passed = 1");
  assert.equal(await merge(), "W1 merged");
});
