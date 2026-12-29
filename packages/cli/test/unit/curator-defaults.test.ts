// Which defaults are taken, and how they reach a draft (ADR 0097).
import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeTaken, splitQuestions, withDefaults } from "../../src/curator-defaults.ts";
import type { NameRules, Questions, TakenDefault } from "../../src/draft.ts";

const rules: NameRules = { mustAsk: ["breaking"], publicNames: ["ERR_[A-Z]+"], answers: "", exists: () => false };
const question: Questions["questions"][number] = {
  field: "outcome.o1", question: "Which?", kind: "behavior", options: ["a", "b", "c"], default: "a", blocks: true,
};
const taken: TakenDefault = {
  field: "outcome.o1", question: "Which?", kind: "behavior", default: "a", options: ["a", "b", "c"],
  at: "2026-01-02T00:00:00.000Z",
};

test("a default is taken only for a known kind that is not the owner's, with no new public name", () => {
  const { default: _, ...noDefault } = question;
  const { kind: __, ...noKind } = question;
  const asked = [
    noDefault,
    noKind,
    { ...question, kind: "breaking" as const },
    { ...question, question: "Add ERR_NEW?" },
    { ...question, options: ["ERR_NEW", "b"], default: "ERR_NEW" },
  ];
  assert.deepEqual(splitQuestions([...asked, question], rules, taken.at), { taken: [taken], asked });
  const known = splitQuestions([{ ...question, question: "Add ERR_OLD?" }], { ...rules, exists: () => true }, taken.at);
  assert.equal(known.taken.length, 1);
});

test("a question taken again replaces its entry, and one that is asked removes it", () => {
  const other = { ...taken, question: "Where?" };
  const again = { ...taken, default: "b" };
  assert.deepEqual(mergeTaken([taken, other], [again], []), [again, other]);
  assert.deepEqual(mergeTaken([taken, other], [], [question]), [other]);
});

test("the same question about two fields is two defaults, each asked and changed on its own", () => {
  const other = { ...taken, field: "outcome.o2", default: "b" };
  assert.deepEqual(mergeTaken([], [taken, other], []), [taken, other]);
  assert.deepEqual(mergeTaken([taken], [other], []), [taken, other]);
  assert.deepEqual(mergeTaken([taken], [other], [question]), [other]);

  const revise = (field: string) => withDefaults(
    { assumptions: [], revised_defaults: [{ field, question: "Which?", answer: "use c" }] },
    [taken, other],
    [{ at: "2026-01-03T00:00:00.000Z", text: "use c" }],
  );
  const { draft, kept, problems } = revise("outcome.o2");
  assert.deepEqual(draft.assumptions.map(({ field }) => field), ["outcome.o1"]);
  assert.deepEqual([kept, problems], [[taken], []]);
  const unknown = revise("outcome.o3");
  assert.deepEqual([unknown.kept.length, unknown.problems.length], [2, 1]);
});

test("a kept default is an assumption with its question, choice and other options", () => {
  const assumption = { field: "scope", kind: "internal" as const, text: "A guess." };
  const { draft, kept, problems } = withDefaults({ assumptions: [assumption] }, [taken], []);
  assert.deepEqual(draft.assumptions, [
    assumption,
    { field: "outcome.o1", kind: "behavior", text: 'Which? Default taken: "a". Other options: "b", "c".' },
  ]);
  assert.deepEqual([kept, problems], [[taken], []]);
});

test("a default is changed only by words of a later answer", () => {
  const later = { at: "2026-01-03T00:00:00.000Z", text: "No, use\n  b instead." };
  const earlier = { at: "2026-01-01T00:00:00.000Z", text: "use b" };
  const revise = (answer: string, replies: typeof later[]) =>
    withDefaults(
      { assumptions: [], revised_defaults: [{ field: "outcome.o1", question: "Which?", answer }] }, [taken], replies,
    );

  const real = revise("use b instead", [later]);
  assert.deepEqual(real, { draft: { assumptions: [] }, kept: [], problems: [] });

  for (const refused of [revise("use c", [later]), revise("use b", [earlier]), revise("  ", [later])]) {
    assert.deepEqual(refused.kept, [taken]);
    assert.equal(refused.problems.length, 1);
    assert.equal("revised_defaults" in refused.draft, false);
  }
});
