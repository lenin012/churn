import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSkillEvalArgs, previewSkillEval, renderSkillEvalPreview } from "../../src/skill-eval.ts";
import type { Scenario, resolveSkillEvalInput } from "../../src/skill-eval-input.ts";

test("skill-eval parses defaults and its exact options", () => {
  assert.deepEqual(parseSkillEvalArgs(["skill", "--repo", "repo"]), {
    skill: "skill", repo: "repo", role: "implementer", scenarios: 3, repeats: 2,
    yes: false, json: false, writeScenarios: false,
  });
  assert.deepEqual(parseSkillEvalArgs(["--json", "--role=reviewer", "skill", "--repo=repo", "--scenarios", "4", "--repeats=5", "--yes"]), {
    skill: "skill", repo: "repo", role: "reviewer", scenarios: 4, repeats: 5,
    yes: true, json: true, writeScenarios: false,
  });
  assert.equal(parseSkillEvalArgs(["skill", "--repo", "repo", "--write-scenarios", "--scenarios", "2"]).writeScenarios, true);
  assert.equal(parseSkillEvalArgs(["skill", "--repo", "repo", "--yes", "--scenarios", "1"]).scenarios, 1);
});

test("skill-eval refuses malformed arguments and conflicting consent", () => {
  for (const args of [
    [], ["skill"], ["--repo", "repo"], ["skill", "extra", "--repo", "repo"],
    ["", "--repo", "repo"], ["skill", "--repo", ""], ["skill", "--repo", "repo", "--role", " "],
    ["skill", "--repo", "repo", "--unknown"], ["skill", "--repo", "repo", "--yes=true"],
    ["skill", "--repo", "repo", "--repo", "other"], ["skill", "--repo", "repo", "--yes", "--yes"],
    ["skill", "--repo", "repo", "--yes", "--write-scenarios"],
    ["skill", "--repo", "repo", "--write-scenarios", "--scenarios", "1"],
    ...["0", "-1", "1.5", "1e2", "", "9007199254740992"].flatMap((value) =>
      ["--scenarios", "--repeats"].map((flag) => ["skill", "--repo", "repo", flag, value])),
  ]) assert.throws(() => parseSkillEvalArgs(args), JSON.stringify(args));
});

test("preview presents delivery, every scenario and the exact trial and review counts", async () => {
  const skill = { name: "sample", files: { "SKILL.md": "Instructions" } };
  const role = { name: "implementer", harness: { type: "codex" }, skills: [skill], permissions: { access: "write" } };
  const input = { repo: "/repo", factory: { definition: { id: "test", roles: { implementer: role } } },
    candidate: skill, placement: "outside", recipients: ["implementer"], role } as unknown as Awaited<ReturnType<typeof resolveSkillEvalInput>>;
  const scenarios = [
    { id: "first", title: "First task", brief: "Do work", kind: "fits", commit: "a".repeat(40), checks: {} },
    { id: "control", title: "Control task", brief: "Other work", kind: "control", commit: "b".repeat(40), checks: {} },
  ] as Scenario[];
  const args = parseSkillEvalArgs(["skill", "--repo", "/repo", "--repeats", "3"]);
  let loads = 0;
  const boundaries = { state: "/state", resolve: async () => input, scenarios: async () => { loads++; return scenarios; } };
  const preview = await previewSkillEval(args, boundaries);
  assert.equal(loads, 1);
  assert.equal(preview.trials, 12);
  assert.equal(preview.reviews, 12);
  const output = renderSkillEvalPreview(preview);
  for (const text of ["file-path listing", "always carried", "on read", "first: First task (fits)",
    "control: Control task (control)", "Do work", "12 trials; 12 review opportunities"]) assert.ok(output.includes(text), text);
  role.permissions.access = "read";
  assert.equal((await previewSkillEval(args, boundaries)).reviews, 0);
  const absent = await previewSkillEval(args, { ...boundaries, scenarios: async () => undefined });
  assert.match(renderSkillEvalPreview(absent), /one read-only generation run/);
  assert.match(renderSkillEvalPreview(absent), /--write-scenarios/);
  await assert.rejects(previewSkillEval(args, { ...boundaries, scenarios: async () => { throw new Error("invalid shipped set"); } }), /invalid shipped set/);
});
