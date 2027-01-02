// The dashboard's recap of the last 24 hours: its data, and how the shipped script draws it.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { recapsOf } from "../../src/dashboard-data.ts";
import { claimAttempt, openDb, setDefaultLanding, setMerged } from "../../src/db.ts";
import { recapRead, recapSource } from "../../src/recap-records.ts";
import { recapOf } from "../../src/recap.ts";
import { type Node, show } from "../dashboard-dom.ts";

const root = mkdtempSync(join(tmpdir(), "churn-recap-dashboard-"));
const previous = { CHURN_STATE_DIR: process.env.CHURN_STATE_DIR, CHURN_CONFIG_DIR: process.env.CHURN_CONFIG_DIR,
  HC_SESSION: process.env.HC_SESSION };

before(() => {
  process.env.CHURN_STATE_DIR = join(root, "state");
  process.env.CHURN_CONFIG_DIR = join(root, "config");
  process.env.HC_SESSION = "test-recap-dashboard";
});
after(() => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

const now = new Date("2026-03-02T00:00:00.000Z");
const landedAt = "2026-03-01T12:00:00.000Z";
const markup = "<img src=x onerror=alert(1)>";
const card = { path: "card", models: { m: {
  input_cost_per_token: 1, output_cost_per_token: 1, cache_read_input_token_cost: 1, cache_creation_input_token_cost: 1,
} } };
const projects = ["one", "two"].map((name) => ({ key: name, name, repo: `/recap/${name}` }));

/** One landed order in each project, with a priced run whose review left a note. */
function records(name: string) {
  const db = openDb(join(root, `${name}.sqlite`));
  for (const project of projects) {
    const slug = `${project.name}-landed`;
    const claim = claimAttempt(db, { factory: "t", repo: project.repo, slug, title: slug, goal: "g", definitionHash: "h",
      role: "reviewer", checks: [], minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id) });
    assert.ok("attemptId" in claim);
    const note = { id: "n", file: "a.ts", startLine: 1, endLine: 2, kind: "other", required: false, state: "open",
      text: `${markup} of ${project.name}` };
    db.prepare(
      `UPDATE attempts SET result = 'reported', outcome = 'approve', reviewed_change = 'c', findings = ?, ended_at = ?,
         model = 'm', input_tokens = 10, cache_read_tokens = 0, cache_creation_tokens = 0, output_tokens = 0
       WHERE attempt_id = ?`,
    ).run(JSON.stringify([note]), landedAt, claim.attemptId);
    const orderId = `t/${slug}`;
    setDefaultLanding(db, orderId, { attemptId: claim.attemptId, target: "main", commit: "c", homeCommit: null,
      changedLines: 3, firstPass: true });
    setMerged(db, orderId, "c");
    db.prepare("UPDATE outbox SET at = ? WHERE name = 'order.merged' AND json_extract(data, '$.id') = ?")
      .run(landedAt, orderId);
  }
  const read = recapRead(db);
  db.close();
  return read;
}

const snapshot = (recaps?: ReturnType<typeof recapsOf>) => ({
  at: now.toISOString(), warnings: [], needs: [], line: [], landed: [], allowance: [], next: [], roadmaps: [],
  ...(recaps && { recaps }),
});

const draw = (recaps?: ReturnType<typeof recapsOf>) => show(snapshot(recaps), now.getTime());
const headings = (node: Node, tag: string) => node.tags(tag).map((found) => found.textContent);
/** The article of each project's recap. */
const articles = (floor: Node) => floor.tags("article");
const SECTIONS = ["Needs you", "Landed", "Reviewer notes", "Done in your name", "Stopped", "Spend"];

test("the snapshot's recap equals the shared projection for the same window", () => {
  const store = records("projection");
  const [first] = recapsOf(projects, [store], [], now, card);
  const shared = recapOf(recapSource("/recap/one", [store], []),
    { from: Date.parse("2026-03-01T00:00:00.000Z"), to: now.getTime(), card });
  assert.deepEqual(first, { project: "one", ...shared });
  assert.equal(first!.landed.items.length, 1);
});

test("all six sections show in order", async () => {
  const { floor } = await draw(recapsOf(projects, [records("order")], [], now, card));
  assert.deepEqual(headings(floor, "h2"), ["The line", "Last 24 hours"]);
  assert.deepEqual(headings(articles(floor)[0]!, "h4"), SECTIONS);
  const text = articles(floor)[0]!.textContent;
  for (const shown of ["Nothing waits for you.", "one-landed", "changed lines: 3", "first pass: yes", "list price: $10.00"]) {
    assert.ok(text.includes(shown), shown);
  }
});

test("only 20 items of a section show, with a count of the rest", async () => {
  const [recap] = recapsOf(projects, [records("many")], [], now, card);
  recap!.doneInYourName.items = Array.from({ length: 22 }, (_, n) =>
    ({ at: landedAt, action: "hold", target: `target-${n}`, justification: null }));
  const { floor } = await draw([recap!]);
  assert.equal(floor.tags("li").filter((node) => node.textContent.includes("target-")).length, 20);
  assert.ok(floor.textContent.includes("2 more not shown"));
});

test("another project's records stay out of the first recap", async () => {
  const recaps = recapsOf(projects, [records("apart")], [], now, card);
  assert.ok(!JSON.stringify(recaps[0]).includes("two"));
  const { floor } = await draw(recaps);
  assert.deepEqual(headings(floor, "h3"), ["one", "two"]);
  assert.ok(!articles(floor)[0]!.textContent.includes("two"));
});

test("markup in a review note is shown literally", async () => {
  const { floor } = await draw(recapsOf(projects, [records("markup")], [], now, card));
  assert.ok(articles(floor)[0]!.textContent.includes(`${markup} of one`));
  assert.deepEqual(floor.tags("img"), []);
});

test("a moved window alone does not redraw", async () => {
  const recaps = recapsOf(projects, [records("moved")], [], now, card);
  const page = snapshot(recaps);
  const { floor, again } = await show(page, now.getTime());
  const drawn = floor.children[0];
  Object.assign(recaps[0]!, { from: "2026-03-01T00:00:05.000Z", to: "2026-03-02T00:00:05.000Z" });
  await again();
  assert.equal(floor.children[0], drawn);
  recaps[0]!.spend.ordersLanded = 2;
  await again();
  assert.notEqual(floor.children[0], drawn);
});

test("a snapshot without recaps draws the other panels and no recap", async () => {
  const { floor } = await draw();
  assert.deepEqual(headings(floor, "h2"), ["The line"]);
  assert.deepEqual(headings(floor, "h4"), []);
});

test("an unread store shows as unavailable, not as empty", async () => {
  const unread = [{ path: "/state/churn.sqlite", kind: "unreadable" as const, message: "private words" }];
  const { floor } = await draw(recapsOf(projects.slice(0, 1), [], unread, now, card));
  const text = floor.textContent;
  assert.equal(text.split("Gap: The records in /state/churn.sqlite could not be read").length, 7);
  for (const empty of ["Nothing waits for you.", "Nothing landed.", "None.", "private words"]) {
    assert.ok(!text.includes(empty), empty);
  }
});

test("a bad rate on the price card leaves the recap without prices, and does not fail the snapshot", () => {
  const store = records("bad-rate");
  const bad = { path: "private card", models: { m: { ...card.models.m, input_cost_per_token: "3" } } };
  const recaps = recapsOf(projects, [store], [], now, bad);
  assert.deepEqual(recaps, recapsOf(projects, [store], [], now, null));
  assert.ok(!JSON.stringify(recaps).includes("private card"));
});

test("missing prices show as unavailable and the other sections remain", async () => {
  const { floor } = await draw(recapsOf(projects, [records("unpriced")], [], now, null));
  const text = articles(floor)[0]!.textContent;
  assert.deepEqual(headings(articles(floor)[0]!, "h4"), SECTIONS);
  for (const shown of ["list price: unavailable", "per landing: unavailable", "price: unavailable", "The price card is unavailable",
    "changed lines: 3", `${markup} of one`]) {
    assert.ok(text.includes(shown), shown);
  }
});
