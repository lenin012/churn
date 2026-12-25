import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { ground, type Rules, type WorkOrder } from "../schema.ts";

const repo = mkdtempSync(join(tmpdir(), "curator-"));
after(() => rmSync(repo, { recursive: true }));
mkdirSync(join(repo, "docs/adr"), { recursive: true });
writeFileSync(join(repo, "docs/adr/0030-journals.md"), "# Journals\n");
writeFileSync(join(repo, "docs/adr/0001-daemon.md"), "# Daemon\n\n- Status: superseded by [0030](0030-journals.md)\n");
writeFileSync(join(repo, "a.ts"), "export const  answer =\t42;\n");

const good: WorkOrder = {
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

test("a grounded order has no problem", () => {
  assert.deepEqual(ground(good, repo), []);
});

const cases: [string, (order: WorkOrder) => void, RegExp][] = [
  ["an evidence file that is missing", (o) => (o.evidence[0]!.file = "b.ts"), /"b\.ts" is not a file/],
  ["a quote that is not in the file", (o) => (o.evidence[0]!.quote = "answer = 7"), /does not occur in a\.ts/],
  ["a changed path that is missing", (o) => (o.scope.change = ["b.ts"]), /"b\.ts" does not exist/],
  ["an added path that exists", (o) => (o.scope.add = ["a.ts"]), /"a\.ts" already exists/],
  [
    "an acceptance of no outcome",
    (o) => o.acceptance.push({ outcome: "o9", check: "inspect", where: "a.ts", shows: "43" }),
    /"o9" is not the id/,
  ],
  ["an outcome with no acceptance", (o) => o.outcome.push({ id: "o2", text: "More." }), /"o2" has no acceptance/],
  ["an ADR that is missing", (o) => (o.decisions.follows = ["0099"]), /"0099" has no file/],
  [
    "a followed ADR that is superseded",
    (o) => (o.decisions.follows = ["0001"]),
    /^ADR 0001 is superseded by 0030; do not rely on it\.$/,
  ],
  [
    "evidence from a superseded ADR",
    (o) => (o.evidence[0] = { claim: "c", file: "docs/adr/0001-daemon.md", quote: "# Daemon" }),
    /^ADR 0001 is superseded by 0030; do not rely on it\.$/,
  ],
  ["an absolute path", (o) => (o.scope.leave = ["/etc"]), /"\/etc" leaves the repository/],
  ["a path with ..", (o) => (o.evidence[0]!.file = "../a.ts"), /"\.\.\/a\.ts" leaves the repository/],
];

for (const [name, spoil, expected] of cases) {
  test(name, () => {
    const order = structuredClone(good);
    spoil(order);
    const problems = ground(order, repo);
    assert.equal(problems.length, 1, problems.join("\n"));
    assert.match(problems[0]!, expected);
  });
}

const rules: Rules = {
  mustAsk: ["public_name"],
  publicNames: ["ERR_[A-Z_]+"],
  answers: "",
  exists: () => false,
};
const naming = () => {
  const order = structuredClone(good);
  order.outcome[0]!.text = "The call fails with ERR_ANSWER.";
  order.acceptance[0]!.shows = "ERR_ANSWER";
  return order;
};

test("an order that guesses nothing of the owner's passes with rules", () => {
  const order = structuredClone(good);
  order.assumptions = [{ field: "scope.add", text: "The test goes in a.test.ts.", kind: "placement" }];
  assert.deepEqual(ground(order, repo, rules), []);
});

test("an assumption of a kind the owner decides", () => {
  const order = structuredClone(good);
  order.assumptions = [{ field: "outcome.o1", text: "The flag is --answer.", kind: "public_name" }];
  assert.deepEqual(ground(order, repo, rules), [
    "The assumption on outcome.o1 is a public_name decision. In this repository the owner decides those: call ask_owner about it.",
  ]);
});

test("a new public name is refused once", () => {
  assert.deepEqual(ground(naming(), repo, rules), [
    '"ERR_ANSWER" is a new public name that the repository does not have. The owner decides public names: call ask_owner, with your proposed name as the first option.',
  ]);
});

test("a public name in the owner's answers is accepted", () => {
  assert.deepEqual(ground(naming(), repo, { ...rules, answers: "Use ERR_ANSWER." }), []);
});

test("a public name that the repository has is accepted", () => {
  assert.deepEqual(ground(naming(), repo, { ...rules, exists: (name) => name === "ERR_ANSWER" }), []);
});

test("a decided entry before any answer", () => {
  const order = structuredClone(good);
  order.decided = [{ field: "outcome.o1", text: "43" }];
  assert.deepEqual(ground(order, repo, rules), ["decided must be empty until the owner has answered a question."]);
});

test("a decided entry of any field is accepted once the owner has answered", () => {
  const order = structuredClone(good);
  order.decided = [{ field: "outcome.o1", text: "43" }];
  assert.deepEqual(ground(order, repo, { ...rules, answers: "43" }), []);
});

const many = (count: number) => Array.from({ length: count }, (_, i) => `new-${i}.ts`);

test("an order that names more files than the limit", () => {
  const order = structuredClone(good);
  order.scope.add = many(10);
  assert.deepEqual(ground(order, repo), [
    "This work order names 11 files; the limit is 10. Call propose_feature and split it.",
  ]);
  order.scope.add = many(9);
  assert.deepEqual(ground(order, repo), []);
});

test("the rules set the file limit of an order", () => {
  assert.deepEqual(ground(good, repo, { ...rules, size: { files: 1 } }), [
    "This work order names 2 files; the limit is 1. Call propose_feature and split it.",
  ]);
});
