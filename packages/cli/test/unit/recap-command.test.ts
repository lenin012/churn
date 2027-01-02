// `churn recap`: its window and its text. The records are stand-ins, so no process starts.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { type RecapDeps, recapCommand, type RecapOptions, windowFlagsMisused } from "../../src/recap-command.ts";
import type { RecapSource } from "../../src/recap-records.ts";

const root = mkdtempSync(join(tmpdir(), "churn-recap-command-"));
const previous = { CHURN_STATE_DIR: process.env.CHURN_STATE_DIR, CHURN_CONFIG_DIR: process.env.CHURN_CONFIG_DIR,
  HC_SESSION: process.env.HC_SESSION };

before(() => {
  process.env.CHURN_STATE_DIR = join(root, "state");
  process.env.CHURN_CONFIG_DIR = join(root, "config");
  process.env.HC_SESSION = "test-recap-command";
});
after(() => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

const now = new Date("2026-03-02T00:00:00.000Z");
const repo = "/no/such/project's";

const empty = (): RecapSource => ({
  project: repo, groups: [], runs: [], rows: [], requests: [], reviews: [], failures: [], operations: [], carried: [],
  feedback: [], notes: [], gaps: [], patchGaps: [],
});

const note = (n: number, fields: Partial<RecapSource["notes"][number]> = {}): RecapSource["notes"][number] => ({
  noteId: `note-${String(n).padStart(2, "0")}`, role: "driver", runId: "s", orderId: null, requestId: null,
  recordedAt: "2026-03-01T12:00:00.000Z", note: `WISH: number ${n}`, ...fields,
});

const operation = (n: number, justification: string | null = null) =>
  ({ id: `o${n}`, at: "2026-03-01T12:00:00.000Z", action: "hold", target: `target-${n}`, grantId: "g", justification });

async function run(options: RecapOptions, source = empty(), deps: RecapDeps = {}) {
  let output = "";
  await recapCommand(options, {
    checkout: () => repo,
    clock: () => now,
    card: async () => ({ path: "card", models: {} }),
    reader: async () => source,
    print: (text) => { output = text; },
    ...deps,
  });
  return output;
}

const windowOf = async (options: RecapOptions) => {
  const { from, to } = JSON.parse(await run({ ...options, json: true }));
  return [from, to];
};

test("the default window is the last 24 hours", async () => {
  let reads = 0;
  let asked = "";
  let checked = "";
  await run({}, empty(), {
    checkout: (dir) => { checked = dir; return repo; },
    clock: () => { reads++; return now; },
    reader: async (project) => { asked = project; return empty(); },
  });
  assert.deepEqual([reads, asked, checked], [1, repo, process.cwd()]);
  assert.deepEqual(await windowOf({}), ["2026-03-01T00:00:00.000Z", now.toISOString()]);
});

test("both window selectors work", async () => {
  assert.deepEqual(await windowOf({ hours: "1.5" }), ["2026-03-01T22:30:00.000Z", now.toISOString()]);
  for (const [since, from] of [
    ["2026-03-01T09:00:00Z", "2026-03-01T09:00:00.000Z"],
    ["2026-03-01T09:00+02:00", "2026-03-01T07:00:00.000Z"],
    ["2024-02-29T23:59:59.5-01:30", "2024-03-01T01:29:59.500Z"],
  ]) assert.deepEqual(await windowOf({ since }), [from, now.toISOString()], since);
});

test("`--since` with `--hours` is refused", async () => {
  await assert.rejects(run({ since: "2026-03-01T00:00:00Z", hours: "1" }), /cannot be used together/);
});

test("a timestamp without a timezone, or with an impossible date, is refused", async () => {
  for (const since of ["2026-03-01T09:00:00", "2026-03-01", "March 1 2026 UTC", "2026-02-30T00:00:00Z",
    "2025-02-29T00:00:00Z", "2026-13-01T00:00:00Z", "2026-03-01T24:00:00Z", "2026-03-01T00:60:00Z",
    "2026-03-01T00:00:60Z", "2026-03-01T00:00:00+24:00", ""]) {
    await assert.rejects(run({ since }), /--since must be a date and time with a timezone/, since);
  }
});

test("a future start is refused", async () => {
  await assert.rejects(run({ since: "2026-03-02T00:00:01Z" }), /must not be in the future/);
});

test("zero, negative, non-numeric, infinite and overflowing hours are refused", async () => {
  for (const hours of ["0", "0.0", "-1", "", "one", "1e3", " 1", "Infinity", "9".repeat(400), "99999999999"]) {
    await assert.rejects(run({ hours }), /--hours must be a number above 0/, hours);
  }
});

test("`--since` and `--hours` belong only to recap", () => {
  for (const values of [{ since: "x" }, { hours: "1" }, { hours: "" }]) {
    assert.equal(windowFlagsMisused("report", values), true);
    assert.equal(windowFlagsMisused("recap", values), false);
  }
  assert.equal(windowFlagsMisused("report", {}), false);
});

test("sections print in order with explicit empty text", async () => {
  const lines = (await run({})).split("\n");
  const at = ["Needs you", "Landed", "Reviewer notes", "Done in your name", "Carried by the driver", "Stopped",
    "Agent feedback", "Spend"].map((title) => lines.indexOf(title));
  assert.ok(at.every((index, i) => index > (at[i - 1] ?? 0)), String(at));
  assert.deepEqual(at.slice(0, 7).map((index) => lines[index + 1]),
    ["  Nothing waits for you.", "  Nothing landed.", "  None.", "  None.", "  None.", "  None.", "  None."]);
});

test("a section with gaps does not say that nothing happened", async () => {
  const text = await run({}, { ...empty(), gaps: ["A database could not be read."], patchGaps: ["A patch is not listed."] });
  assert.ok(!text.includes("Nothing waits for you.") && !text.includes("Nothing landed.") && !text.includes("None."));
  assert.equal(text.split("\n").filter((line) => line === "  Gap: A database could not be read.").length, 8);
  assert.match(text, /Gap: A patch is not listed\./);
});

test("21 items print 20, the count and the command, and JSON keeps all 21", async () => {
  const source = { ...empty(), operations: Array.from({ length: 21 }, (_, n) => operation(n)) };
  const text = await run({ hours: "48" }, source);
  assert.equal(text.match(/ hold "target-/g)!.length, 20);
  assert.ok(text.includes(`  1 more not shown: churn recap --repo '/no/such/project'\\''s' --hours 48 --json`), text);
  assert.match(await run({ since: "2026-03-01T00:00:00Z" }, source), /--since '2026-03-01T00:00:00Z' --json/);
  assert.equal(JSON.parse(await run({ json: true }, source)).doneInYourName.items.length, 21);
});

const carried = (n: number) =>
  ({ command: "curate answer" as const, target: `request-${n}`, at: "2026-03-01T12:00:00.000Z" });

/** The lines of one section, without its heading. */
const linesOf = (text: string, title: string) => text.split(`\n${title}\n`)[1]!.split("\n\n")[0]!.split("\n");

test("a carried answer and a relay action each show only under their own heading", async () => {
  const text = await run({}, { ...empty(), operations: [operation(1)], carried: [carried(2)] });
  assert.deepEqual(linesOf(text, "Done in your name"), [`  - "2026-03-01T12:00:00.000Z" hold "target-1"`]);
  assert.deepEqual(linesOf(text, "Carried by the driver"),
    [`  - "2026-03-01T12:00:00.000Z" churn curate answer "request-2"`]);
});

test("every carried action prints, and JSON has none of them", async () => {
  const source = { ...empty(), carried: Array.from({ length: 21 }, (_, n) => carried(n)) };
  const text = await run({}, source);
  assert.equal(linesOf(text, "Carried by the driver").length, 21);
  assert.ok(!text.includes("more not shown"));
  const json = await run({ json: true }, source);
  assert.deepEqual(Object.keys(JSON.parse(json)), ["repo", "from", "to", "needsYou", "landed", "reviewerNotes",
    "doneInYourName", "stopped", "spend", "feedback"]);
  assert.ok(!json.includes("request-0"));
});

test("every feedback note prints and JSON has the count and all of them", async () => {
  const source = { ...empty(), notes: Array.from({ length: 21 }, (_, n) => note(n)) };
  source.notes[1] = note(1, { role: "curator", runId: "c", requestId: "r" });
  source.notes[2] = note(2, { role: "foreman", runId: "f", orderId: "t/one" });
  const text = await run({}, source);
  const lines = linesOf(text, "Agent feedback");
  assert.equal(lines.length, 21);
  assert.ok(!text.includes("more not shown"));
  assert.deepEqual(lines.slice(0, 3), [
    `  - note-00, role: driver, session: s, recorded: 2026-03-01T12:00:00.000Z, note: "WISH: number 0"`,
    `  - note-01, role: curator, run: c, request: r, recorded: 2026-03-01T12:00:00.000Z, note: "WISH: number 1"`,
    `  - note-02, role: foreman, run: f, order: t/one, recorded: 2026-03-01T12:00:00.000Z, note: "WISH: number 2"`,
  ]);
  const { feedback } = JSON.parse(await run({ json: true }, source));
  assert.equal(feedback.count, 21);
  assert.deepEqual(feedback.items, source.notes);
  assert.deepEqual(feedback.gaps, []);
});

test("an unreadable time is a gap", async () => {
  const worker: RecapSource["feedback"][number] = { attemptId: "a", orderId: "t/one", taskId: "t/one#1",
    role: "implementer", harness: null, result: "reported", endedAt: "never", refusedCalls: null, note: "WISH: x" };
  // A copy of a note from another database counts once.
  const source = { ...empty(), feedback: [worker], notes: [note(1, { recordedAt: "later" }), note(1, { recordedAt: "later" })] };
  const gap = "2 feedback entries have no readable time, so they are not listed.";
  assert.deepEqual(linesOf(await run({}, source), "Agent feedback"), [`  Gap: ${gap}`]);
  assert.deepEqual(JSON.parse(await run({ json: true }, source)).feedback, { count: 0, items: [], gaps: [gap] });
});

test("control and format characters are escaped in JSON and parse back unchanged", async () => {
  const text = "WISH: \u001b\u007f\u009b\u061c\u200e\u2028\u202e\u2066 end";
  const json = await run({ json: true }, { ...empty(), notes: [note(1, { note: text })] });
  assert.doesNotMatch(json, /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/);
  assert.equal(JSON.parse(json).feedback.items[0].note, text);
});

test("line breaks and control text in a note cannot make a heading or a terminal command", async () => {
  const note = `x\nSpend\r\u001b[2J\u009b\u2028\u202e${"y".repeat(500)}`;
  const text = await run({}, { ...empty(), operations: [operation(1, note)] });
  assert.equal(text.split("\n").filter((line) => line === "Spend").length, 1);
  assert.doesNotMatch(text, /[\r\u001b\u009b\u2028\u202e]/);
  assert.match(text, /why: "x\\nSpend\\r\\u001b\[2J\\u009b\\u2028\\u202ey+…"/);
  assert.ok(!text.includes("y".repeat(200)));
});

test("an unreadable price card leaves spend unavailable without its error text", async () => {
  const card = async () => { throw new Error("private path of the card"); };
  const text = await run({}, empty(), { card });
  assert.match(text, /list price: not recorded/);
  assert.match(text, /Gap: The price card is unavailable/);
  assert.ok(!text.includes("private path"));
  assert.ok(!(await run({ json: true }, empty(), { card })).includes("private path"));
});
