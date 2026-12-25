import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { ground, type WorkOrder } from "../schema.ts";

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
  route: "direct",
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
  ["a split route with no split", (o) => (o.route = "split"), /split is empty/],
  ["a split with another route", (o) => (o.split = [{ title: "t", need: "n" }]), /route is direct/],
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
