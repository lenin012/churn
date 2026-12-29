// The ADR numbers that Hand in gives work orders (ADR 0098).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { adrNumbersSection } from "../../src/adr-numbers.ts";
import {
  adrNumbersOf, cancelOrder, createRequest, type Db, type DraftOrder, handIn, openDb, setMerged, transaction,
} from "../../src/db.ts";

const root = mkdtempSync(join(tmpdir(), "churn-adr-numbers-"));
after(() => rmSync(root, { recursive: true, force: true }));

let databases = 0;
const newDb = () => openDb(join(root, `${databases++}.sqlite`));

const drafted = (db: Db, repo = "/repo") => {
  const requestId = createRequest(db, { repo, text: "x" });
  db.prepare("UPDATE requests SET state = 'drafted' WHERE request_id = ?").run(requestId);
  return requestId;
};
const draft = (id: string, adrs?: string[]): DraftOrder =>
  ({ id, title: id, slug: id, goal: "g", after: [], kind: "feat", need: "n", files: [], adrs });
const numbering = (highest = () => 7) => ({ directory: "docs/adr", filenamePattern: "^(\\d+)-", highest });
const factory = (highest?: () => number) => ({ id: "t", hash: "h", adrNumbering: numbering(highest) });
const give = (db: Db, adrs: string[], made = factory(), repo = "/repo") =>
  handIn(db, drafted(db, repo), made, () => [draft("o", adrs)])[0]!.orderId;
const numbers = (db: Db, orderId: string) => adrNumbersOf(db, orderId).map((adr) => adr.number);
const rows = (db: Db) => db.prepare("SELECT COUNT(*) AS n FROM adr_numbers").get()!.n;
const never = () => assert.fail("the default branch must not be read");

test("the brief section names each number, decision, directory and pattern, and is empty for none", () => {
  const where = { directory: "notes/decisions", filenamePattern: "^D(\\d+)_" };
  const section = adrNumbersSection([
    { number: 8, decision: "A store.", ...where },
    { number: 9, decision: "A\ncache.", ...where },
  ]);
  assert.match(section, /^This work order has these ADR numbers:\n/);
  for (const text of [
    "- 8: A store.\n- 9: A cache.\n", "`notes/decisions`", "`^D(\\d+)_`", "leading zeros",
    "Use only these numbers for new ADRs. Take another only if a check reports a duplicate, and then as that check says.",
  ]) {
    assert.ok(section.includes(text), text);
  }
  assert.equal(adrNumbersSection([]), "");
});

test("numbers start above the highest, without filling gaps, one for each description", () => {
  const db = newDb();
  const first = give(db, ["A store.", "A cache."]);
  const where = { directory: "docs/adr", filenamePattern: "^(\\d+)-" };
  assert.deepEqual(adrNumbersOf(db, first), [
    { number: 8, decision: "A store.", ...where },
    { number: 9, decision: "A cache.", ...where },
  ]);
  // The default branch has moved past a gap.
  assert.deepEqual(numbers(db, give(db, ["A log."], factory(() => 20))), [21]);
  db.close();
});

test("a number is not given again, whatever became of its order", () => {
  const db = newDb();
  const first = give(db, ["a"]);
  const second = give(db, ["b"]);
  assert.deepEqual(numbers(db, second), [9]);
  cancelOrder(db, first);
  setMerged(db, second, "commit");
  assert.deepEqual(numbers(db, give(db, ["c"])), [10]);
  assert.deepEqual(numbers(db, first), [8]);
  db.close();
});

test("a repeat adds nothing, and a failed outer transaction consumes nothing", () => {
  const db = newDb();
  const requestId = drafted(db);
  const hand = () => handIn(db, requestId, factory(), () => [draft("o", ["a"])]);
  assert.throws(() => transaction(db, () => {
    hand();
    throw new Error("later");
  }), /later/);
  assert.equal(rows(db), 0);
  const [made] = hand();
  assert.deepEqual(hand(), []);
  assert.equal(rows(db), 1);
  assert.deepEqual(numbers(db, made!.orderId), [8]);
  db.close();
});

test("a highest number that cannot be read fails the hand-in", () => {
  const db = newDb();
  const requestId = drafted(db);
  assert.throws(() => handIn(db, requestId, factory(() => {
    throw new Error("unreadable");
  }), () => [draft("o", ["a"])]), /unreadable/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM orders").get()!.n, 0);
  db.close();
});

test("each slice gets only its own numbers, and the landing order none", () => {
  const db = newDb();
  const brief = { need: "n", decisions: { follows: [], needs_adr: null }, assumptions: [], slices: [], settled: [] };
  const landing = { title: "Land", slug: "land", goal: "g", brief: "b", role: "r", checks: [], files: [] };
  const made = handIn(
    db, drafted(db), factory(), () => [draft("s1", ["a"]), draft("s2"), draft("s3", ["b", "c"])],
    () => ({ title: "f", target: "churn/f", brief, landing }),
  );
  assert.deepEqual(made.map(({ orderId }) => numbers(db, orderId)), [[8], [], [9, 10], []]);
  db.close();
});

test("without numbering or a description nothing is reserved, and the default branch is not read", () => {
  const db = newDb();
  handIn(db, drafted(db), { id: "t", hash: "h" }, () => [draft("o", ["a"])]);
  for (const adrs of [undefined, [], ["", "  "]]) {
    handIn(db, drafted(db), factory(never), () => [draft("o", adrs)]);
  }
  assert.equal(rows(db), 0);
  db.close();
});

test("the sequence is the factory's, wherever its checkout is", () => {
  const db = newDb();
  give(db, ["a"]);
  assert.deepEqual(numbers(db, give(db, ["b"], factory(), "/moved")), [9]);
  assert.deepEqual(numbers(db, give(db, ["c"], { ...factory(), id: "u" })), [8]);
  db.close();
});
