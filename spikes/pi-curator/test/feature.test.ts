import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { groundFeature, waves, type Feature, type Rules } from "../schema.ts";

const repo = mkdtempSync(join(tmpdir(), "curator-"));
after(() => rmSync(repo, { recursive: true }));
writeFileSync(join(repo, "a.ts"), "export const answer = 42;\n");
writeFileSync(join(repo, "b.ts"), "");

const slice = (id: string, touches: string[], adds: string[], afterIds: string[]): Feature["slices"][number] => ({
  id,
  title: `Slice ${id}`,
  kind: "feat",
  change: "Change it.",
  outcome: "It is changed.",
  proof: { check: "inspect", where: "a.ts", shows: "the change" },
  touches,
  adds,
  after: afterIds,
});

const good: Feature = {
  title: "Change the answer",
  need: "The answer is wrong.",
  evidence: [{ claim: "The answer is 42.", file: "a.ts", quote: "export const answer = 42;" }],
  decisions: { follows: [], needs_adr: null },
  assumptions: [],
  decided: [],
  slices: [
    slice("s1", ["a.ts"], ["c.ts"], []),
    slice("s2", ["b.ts"], ["b.test.ts"], []),
    slice("s3", ["c.ts"], [], ["s1"]),
    // Reaches what s1 adds and changes through s3.
    slice("s4", ["a.ts", "c.ts"], [], ["s3"]),
  ],
};
good.slices[1]!.proof = { check: "test", where: "b.test.ts", shows: "43" };

test("a grounded feature has no problem", () => {
  assert.deepEqual(groundFeature(good, repo), []);
});

test("waves are the slices that can be built at the same time", () => {
  assert.deepEqual(waves(good), [["s1", "s2"], ["s3"], ["s4"]]);
});

const rules: Rules = { mustAsk: [], publicNames: ["ERR_[A-Z_]+"], answers: "", exists: () => false };

const cases: [string, (feature: Feature) => void, string, Rules?][] = [
  ["an id used twice", (f) => (f.slices[1]!.id = "s1"), "Slice id s1 is used twice."],
  [
    "an after that names a later slice",
    (f) => (f.slices[1]!.after = ["s3"]),
    "Slice s2 is after s3, which is not an earlier slice.",
  ],
  ["a path that leaves", (f) => f.slices[1]!.adds.push("../x.ts"), 'Slice s2 adds "../x.ts" leaves the repository.'],
  [
    "an added path that exists",
    (f) => ((f.slices[2]!.adds = ["b.ts"]), (f.slices[2]!.after = ["s1", "s2"]), (f.slices[3]!.after = ["s3"])),
    "Slice s3 adds b.ts, which already exists.",
  ],
  [
    "a path added twice",
    (f) => (f.slices[2]!.adds = ["c.ts"]),
    "Slices s1 and s3 both add c.ts.",
  ],
  [
    "a touched path that nothing before it adds",
    (f) => f.slices[1]!.touches.push("d.ts"),
    "Slice s2 touches d.ts, which does not exist and no slice it waits for adds.",
  ],
  [
    "too many files",
    (f) => f.slices[1]!.adds.push("d.ts"),
    "Slice s2 names 3 files; the limit is 2. Split it.",
    { ...rules, size: { files: 2 } },
  ],
  [
    "two slices on one file that do not wait",
    (f) => f.slices[0]!.touches.push("b.ts"),
    "Slices s1 and s2 both change b.ts and neither waits for the other; they would collide at merge. Add one to the other's after, or move the change.",
  ],
  [
    "a test that the slice neither touches nor adds",
    (f) => (f.slices[1]!.proof.where = "other.test.ts"),
    "Slice s2 proves itself with other.test.ts, which it neither touches nor adds.",
  ],
  [
    "a new public name in a slice",
    (f) => (f.slices[1]!.change = "Throw ERR_ANSWER."),
    '"ERR_ANSWER" is a new public name that the repository does not have. The owner decides public names: call ask_owner, with your proposed name as the first option.',
    rules,
  ],
  [
    "evidence that is not in the file",
    (f) => (f.evidence[0]!.quote = "answer = 7"),
    'The quote "answer = 7" does not occur in a.ts.',
  ],
];

for (const [name, spoil, expected, withRules] of cases) {
  test(name, () => {
    const feature = structuredClone(good);
    spoil(feature);
    assert.deepEqual(groundFeature(feature, repo, withRules), [expected]);
  });
}
