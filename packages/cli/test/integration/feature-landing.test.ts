// A whole feature from hand-in to the default branch: the stand-in foreman against a fake model, which answers only it.
import { git, repo, until } from "../env.ts";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { assertLayout, referencesOf, sectionOf } from "../brief-layout.ts";
import {
  attemptsOf, briefOf, commitOnMain, deliver, enroll, held, holdLine, inLine, ledger, ledgerLines, mainHead, merged,
  mergeFailures, model, needing, options, orderOf, repairing, rolesOf, rows, slice, testProofs,
} from "../feature-landing-env.ts";

test("slices land on the feature branch, and the proved whole feature lands on main", options, async () => {
  const landing = "land-a-proved-feature";
  model.scripts["proof-one"] = deliver("proof-one", ["changes_requested", "approve"]);
  model.scripts["proof-two"] = deliver("proof-two", ["approve"]);
  const main = mainHead();
  let moved: string;
  const slices = [slice("s1", "proof-one", []), slice("s2", "proof-two", ["s1"])];
  // Main moves while the landing waits in line, so that the merge has to rebase.
  const release = holdLine();
  try {
    await enroll("A proved feature", slices, "write verified yes");
    await until(() => inLine() === 2, "the landing to wait");
    assert.equal(mainHead(), main);
    moved = commitOnMain("moved");
  } finally {
    release();
  }
  await merged(landing);

  for (const slug of ["proof-one", "proof-two"]) assert.equal(orderOf(slug).state, "merged");
  assert.deepEqual(rolesOf("proof-one"), ["implementer", "reviewer", "implementer", "reviewer"]);
  assert.match(briefOf(attemptsOf("proof-one")[3]!.attempt_id!), /^\+fixed$/m);

  assert.deepEqual(rolesOf(landing), ["tester-fixer"]);
  const brief = briefOf(attemptsOf(landing)[0]!.attempt_id!);
  for (const part of ["A proved feature is missing.", "Draft decisions", '"0032"', "The first."]) {
    assert.ok(brief.includes(part), part);
  }
  for (const { title, outcome, proof } of slices) {
    for (const part of [`Outcome: ${outcome}`, `Proof (inspect, ${proof.where}): ${proof.shows}`]) {
      assert.ok(brief.includes(part), `${title}: ${part}`);
    }
  }
  // Each slice's section links the newest report of its own implementer.
  const sliceTexts = sectionOf(brief, "Slices").split(/^### /m).slice(1);
  assert.deepEqual(sliceTexts.map((text) => [text.split("\n")[0], referencesOf(text).map(({ content }) => content.toString().trim())]), [
    ["s1: proof-one", ["Wrote proof-one fixed."]],
    ["s2: proof-two", ["Wrote proof-two yes."]],
  ]);
  assert.doesNotMatch(brief, /Wrote proof-/);
  assertLayout(brief, [
    "Assignment", "Outcomes", "Report", "The feature's need", "Settled decisions", "Draft decisions", "Draft assumptions",
    "Slices", "Changed files",
  ]);
  assert.doesNotMatch(brief, /diff --git/);
  assert.deepEqual(sectionOf(brief, "Changed files").match(/(?<=^- `)[^`]+(?=`: \+1 -0$)/gm), ["proof-one", "proof-two"]);

  const candidate = orderOf(landing).merged_commit!;
  assert.equal(mainHead(), candidate);
  assert.equal(git(repo, "rev-parse", `${candidate}~${git(repo, "rev-list", "--count", `${moved}..${candidate}`)}`), moved);
  // Only the landing order records a landing, of the whole feature; a slice's review had asked for changes.
  const numstat = git(repo, "diff", "--numstat", moved!, candidate).split("\n")
    .reduce((sum, row) => sum + row.split("\t").slice(0, 2).reduce((some, n) => some + Number(n), 0), 0);
  assert.deepEqual(
    rows(`SELECT order_id, changed_lines, first_pass FROM default_landings
      WHERE order_id IN ('t/${landing}', 't/proof-one', 't/proof-two')`),
    [{ order_id: `t/${landing}`, changed_lines: numstat, first_pass: 0 }],
  );
  const proofs = rows(`SELECT name, commit_sha, passed FROM proofs WHERE order_id = 't/${landing}'
    AND instr(log_path, '/merge/') ORDER BY rowid`);
  assert.deepEqual(proofs, ["install", "typecheck", "test"].map((name) => ({ name, commit_sha: candidate, passed: 1 })));
  const lines = ledgerLines();
  for (const name of ["install", "typecheck", "test"]) {
    const runs = lines.filter(({ check, commit }) => check === name && commit === candidate);
    assert.deepEqual(runs.map(({ edge }) => edge), ["start", "end"], name);
  }
  // Only the landing order ran anything besides the typecheck.
  assert.deepEqual(
    [...new Set(lines.filter(({ check }) => check !== "typecheck").map(({ branch }) => branch))],
    [`churn/${landing}`],
  );
});

test("two ready features and a diagnostic take turns, and the diagnostic proves nothing", options, async () => {
  const landings = ["land-a-diagnosed-feature", "land-a-plain-feature"] as const;
  for (const slug of ["queue-one", "queue-two"]) model.scripts[slug] = deliver(slug, ["approve"]);
  writeFileSync(ledger, "");
  // Holds the line until the diagnostic and a landing wait in it together.
  const release = holdLine();
  try {
    try {
      await enroll("A diagnosed feature", [slice("s1", "queue-one", [])], "write diagnosed yes\nchurn check test");
      await enroll("A plain feature", [slice("s1", "queue-two", [])], "write plain yes");
      await until(() => inLine() === 3, "the diagnostic and a landing to wait");
      assert.deepEqual(ledgerLines().filter(({ check }) => check !== "typecheck"), []);
      // Whichever goes first stays in its check, so that the other would have to overlap it to start.
      writeFileSync(held, "");
    } finally {
      release();
    }
    const starts = () => ledgerLines().filter(({ edge, check }) => edge === "start" && check !== "typecheck");
    await until(() => starts().length > 0, "the first turn to start");
    assert.deepEqual([starts().length, inLine()], [1, 2]);
  } finally {
    rmSync(held, { force: true });
  }
  for (const slug of landings) await merged(slug);

  // The diagnostic ran one test, and each landing ran an install and a test. No two overlapped.
  const turns = ledgerLines().filter(({ check }) => check !== "typecheck");
  assert.equal(turns.length, 10);
  for (let i = 0; i < turns.length; i += 2) {
    assert.deepEqual(turns[i + 1], { ...turns[i]!, edge: "end" });
    assert.equal(turns[i]!.edge, "start");
  }
  const [diagnosed] = landings;
  assert.equal(turns.filter(({ check, branch }) => check === "test" && branch === `churn/${diagnosed}`).length, 4);
  assert.deepEqual(
    rows(`SELECT commit_sha, instr(log_path, '/merge/') > 0 AS merge FROM proofs
      WHERE order_id = 't/${diagnosed}' AND name = 'test'`),
    [{ commit_sha: orderOf(diagnosed).merged_commit, merge: 1 }],
  );
});

test("a failed candidate leaves main, and its repair waits in line again and lands once proved", options, async () => {
  const landing = "land-a-mended-feature";
  model.scripts["mend-one"] = deliver("mend-one", ["approve"]);
  await needing("mended", async (main) => {
    let release: (() => void) | undefined;
    let atFailure: string | undefined;
    model.scripts[landing] = repairing(() => {
      atFailure = mainHead();
      release = holdLine();
    });
    try {
      await enroll("A mended feature", [slice("s1", "mend-one", [])], "", "write mended yes");
      await until(() => release && inLine() === 2, "the repaired candidate to wait");
      assert.deepEqual([atFailure, mainHead(), orderOf(landing).state], [main, main, "open"]);
    } finally {
      release?.();
    }
    await merged(landing);

    const [failure, ...more] = mergeFailures(landing);
    assert.deepEqual([failure.cause, more], ["check", []]);
    const told = briefOf(attemptsOf(landing)[1]!.attempt_id!);
    assert.ok(told.includes(`The merge failed the check \`test\` on the commit \`${failure.commit}\` rebased onto main`));
    const [copy] = referencesOf(told).filter(({ path }) => path.endsWith(".log"));
    assert.deepEqual(copy!.content, readFileSync(failure.checks[0].logPath));
    assert.ok(told.includes(`\nWhole log: \`${copy!.path}\`\n`), told);
    assert.ok(!told.includes(failure.checks[0].logPath), told);
    assert.match(told, /~~~~\nMISSING-mended\nchurn: a check gets only a short environment\..*\n~~~~/);
    const candidate = orderOf(landing).merged_commit!;
    assert.equal(mainHead(), candidate);
    assert.deepEqual(testProofs(landing), [
      { commit_sha: failure.commit, passed: 0 },
      { commit_sha: candidate, passed: 1 },
    ]);
  });
});
