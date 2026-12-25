import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { groundOrder, type OrderDraft } from "../src/draft.ts";

const repo = mkdtempSync(join(tmpdir(), "sf-draft-"));
after(() => rmSync(repo, { recursive: true }));
mkdirSync(join(repo, "docs/adr"), { recursive: true });
writeFileSync(join(repo, "docs/adr/0030-journals.md"), "# Journals\n");
writeFileSync(join(repo, "docs/adr/0001-daemon.md"), "# Daemon\n\n- Status: superseded by [0030](0030-journals.md)\n");
writeFileSync(join(repo, "a.ts"), "export const  answer =\t42;\n");

const good: OrderDraft = {
  title: "Change the answer",
  kind: "fix",
  need: "The answer is wrong.",
  evidence: [{ claim: "The answer is 42.", file: "a.ts", quote: "export const answer = 42;" }],
  outcome: [{ id: "o1", text: "The answer is 43." }],
  acceptance: [{ outcome: "o1", check: "test", where: "a.test.ts", shows: "43" }],
  scope: { change: ["a.ts"], add: ["a.test.ts"], leave: ["docs/**"] },
  decisions: { follows: ["0030"], needs_adr: null },
  assumptions: [],
  decided: [],
};

const problems = (order: OrderDraft) => groundOrder(order, repo);
const many = (count: number) => Array.from({ length: count }, (_, i) => `new-${i}.ts`);

test("a grounded draft has no problem", () => {
  assert.deepEqual(problems(good), []);
});

test("a draft that names 10 files has no problem", () => {
  const order = structuredClone(good);
  order.scope.add = many(9);
  assert.deepEqual(problems(order), []);
});

const superseded = "ADR 0001 is superseded by 0030; do not rely on it.";

const cases: [string, (order: OrderDraft) => void, string][] = [
  [
    "an evidence path that leaves",
    (o) => (o.evidence[0]!.file = "../a.ts"),
    'The path "../a.ts" in evidence.file leaves the repository.',
  ],
  [
    "a changed path that leaves",
    (o) => (o.scope.change = ["../a.ts"]),
    'The path "../a.ts" in scope.change leaves the repository.',
  ],
  ["an added path that is absolute", (o) => (o.scope.add = ["/b.ts"]), 'The path "/b.ts" in scope.add leaves the repository.'],
  ["a left path that is absolute", (o) => (o.scope.leave = ["/etc"]), 'The path "/etc" in scope.leave leaves the repository.'],
  [
    "a test path that leaves",
    (o) => (o.acceptance[0]!.where = "x/../../a.test.ts"),
    'The path "x/../../a.test.ts" in acceptance.where leaves the repository.',
  ],
  [
    "an evidence file that is missing",
    (o) => (o.evidence[0]!.file = "b.ts"),
    'The path "b.ts" in evidence.file is not a file in the repository.',
  ],
  [
    "a changed path that is missing",
    (o) => (o.scope.change = ["b.ts"]),
    'The path "b.ts" in scope.change is not a file in the repository.',
  ],
  [
    "a changed path that is a directory",
    (o) => (o.scope.change = ["docs"]),
    'The path "docs" in scope.change is not a file in the repository.',
  ],
  ["a quote that is not in the file", (o) => (o.evidence[0]!.quote = "answer = 7"), 'The quote "answer = 7" does not occur in a.ts.'],
  ["an empty quote", (o) => (o.evidence[0]!.quote = " "), 'The quote " " does not occur in a.ts.'],
  [
    "evidence from a superseded ADR",
    (o) => (o.evidence[0] = { claim: "c", file: "docs/adr/0001-daemon.md", quote: "# Daemon" }),
    superseded,
  ],
  ["a followed ADR that is superseded", (o) => (o.decisions.follows = ["0001"]), superseded],
  ["an ADR that is missing", (o) => (o.decisions.follows = ["0099"]), 'decisions.follows "0099" has no file docs/adr/0099-*.md.'],
  ["an added path that exists", (o) => (o.scope.add = ["a.ts"]), 'The path "a.ts" in scope.add already exists.'],
  [
    "an acceptance of no outcome",
    (o) => o.acceptance.push({ outcome: "o9", check: "inspect", where: "a.ts", shows: "43" }),
    'acceptance.outcome "o9" is not the id of an outcome.',
  ],
  ["an outcome with no acceptance", (o) => o.outcome.push({ id: "o2", text: "More." }), 'Outcome "o2" has no acceptance.'],
  [
    "more files than the limit",
    (o) => (o.scope.add = many(10)),
    "This work order names 11 files, over the limit of 10; propose a feature that splits it.",
  ],
];

for (const [name, spoil, expected] of cases) {
  test(name, () => {
    const order = structuredClone(good);
    spoil(order);
    assert.deepEqual(problems(order), [expected]);
  });
}
