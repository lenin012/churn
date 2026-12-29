// The planner prompts ask for reading notes and the implementer prompts use them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const root = new URL("../../../../", import.meta.url);
const read = (file: string) => readFileSync(new URL(file, root), "utf8");
const flat = (text: string) => text.replace(/\s+/g, " ");
const has = (file: string, sentences: string[], text = read(file)) => {
  for (const sentence of sentences) assert.ok(flat(text).includes(sentence), `${file} lacks: ${sentence}`);
};

const starter = "packages/cli/assets/starter-factory";
const livePlanner = ".factory/workers/planner/worker.md";
const planners = [livePlanner, `${starter}/workers/planner/worker.md`];
const plans = [".factory/stages/plan.md", `${starter}/stages/plan.md`];
const architecture = ".factory/stages/architecture-plan.md";
const layout = ".factory/stages/layout-plan.md";
const implementers = [".factory/workers/implementer/worker.md", `${starter}/workers/implementer/worker.md`];

const NAME_FILES =
  "For each step name the files to change and, separately, the files only to read, each with the functions, types or named sections that matter in it.";
const LINE_RANGE = "A line range may be added to such a name, but never replaces it.";
const RULED_OUT = "If you looked somewhere and ruled it out, say where and why in one or two lines.";
const HOW_TO_CHECK = "Say how to check each step.";
const READ_FIRST =
  "If your brief names places to read, read those first, then read further only as the step needs; you may read other files.";
const REPORT_WRONG = "If a named place was wrong, or one that you needed was not named, say which in your report.";
const GO_ON = "That alone does not make the plan wrong and is no reason to stop: find the right place and go on.";

test("the planner roles and plan prompts ask for reading notes", () => {
  for (const file of [...planners, ...plans, architecture, layout]) has(file, [NAME_FILES, LINE_RANGE, RULED_OUT]);
  for (const file of [...planners, architecture, layout]) has(file, [HOW_TO_CHECK]);
  for (const file of plans) has(file, ["Give the command that shows each step works.", "End with what is out of scope."]);
  for (const file of planners) has(file, ["Write these notes inside the step"]);
});

test("a feature's step briefs carry the reading notes", () => {
  const paragraph = read(livePlanner)
    .split("\n\n")
    .find((part) => part.startsWith("If your brief holds a whole feature"));
  assert.ok(paragraph, `${livePlanner} lacks the feature paragraph`);
  has(
    livePlanner,
    [
      "the files to change and the files only to read, with the places that matter in each, what you ruled out and why, the change, the test to write, how to check it, and which slice it belongs to.",
      "Keep a step near 400 changed lines.",
    ],
    paragraph,
  );
});

test("the lane prompts keep their limits", () => {
  has(architecture, [
    "Plan only the `fix now` findings",
    "The lane's cap is 1,200 changed lines for a step, but the implementer's own limit is 400, so keep each step under 400.",
    "docs/architecture/<order slug>.md",
  ]);
  has(layout, ["Keep each step under 400 changed lines.", "exactly one `screens` block"]);
});

test("the implementer roles start from the named places", () => {
  for (const file of implementers) has(file, [READ_FIRST, REPORT_WRONG, GO_ON]);
});
