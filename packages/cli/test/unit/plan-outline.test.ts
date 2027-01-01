// The steps that a brief lists of a linked plan.
import assert from "node:assert/strict";
import { test } from "node:test";
import { planSteps } from "../../src/plan-outline.ts";

const cut = (plan: string) => planSteps(plan).map(({ first, last }) => plan.split("\n").slice(first - 1, last).join("\n"));

test("reads headed steps, with their goals, file sets and lines, and ignores fences and inner lists", () => {
  const first = [
    "## Step 1: First thing", "", "**Goal:** Do the", "first thing.", "", "**Files to change:**",
    "- `src/a.ts`: `alpha`", "- `b.md:3-9` and `src/a.ts`", "", "**Files only to read:** none", "",
    "**Change:**", "1. Edit.", "2. Test `other.ts`.", "", "```", "## Step 9", "```",
  ];
  const second = ["## Step 2: Second thing", "Files to change: `c/d`, `plain`"];
  const plan = ["# Plan", "", ...first, ...second, "## Out of scope", "Nothing."].join("\n");
  assert.deepEqual(planSteps(plan), [
    { n: 1, title: "First thing", goal: "Do the first thing.", first: 3, last: 20, change: ["src/a.ts", "b.md"], read: [] },
    { n: 2, title: "Second thing", goal: "Second thing", first: 21, last: 22, change: ["c/d"] },
  ]);
  assert.deepEqual(cut(plan), [first.join("\n"), second.join("\n")]);
});

test("reads each form of a step", () => {
  for (const [one, two] of [
    ["### Step 1. One", "### Step 2. Two"],
    ["**Step 1: One**", "**Step 2: Two**"],
    ["Step 1 - One", "Step 2 - Two"],
    ["## 1. One", "## 2. Two"],
    ["1. One", "2. Two"],
  ]) {
    const plan = `Intro.\n${one}\nbody\n${two}\nbody\n## Out of scope\nx`;
    assert.deepEqual(planSteps(plan).map(({ n, title }) => [n, title]), [[1, "One"], [2, "Two"]], plan);
    assert.deepEqual(cut(plan), [`${one}\nbody`, `${two}\nbody`], plan);
  }
});

test("a file set that is not said stays unknown, and a long goal is cut", () => {
  const [step] = planSteps(`1. One\n   Goal: ${"g".repeat(400)}\n   - Files to change: as needed\n`);
  assert.equal(step!.goal, `${"g".repeat(300)}…`);
  assert.deepEqual([step!.change, step!.read], [undefined, undefined]);
});

test("gives no steps where the numbers repeat or skip, or there are none", () => {
  for (const plan of ["## Step 1\n## Step 1", "1. a\n3. b", "Just do it.\nThen stop.", ""]) {
    assert.deepEqual(planSteps(plan), [], plan);
  }
});
