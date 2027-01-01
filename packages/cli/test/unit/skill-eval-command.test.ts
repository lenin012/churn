import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSkillEvalArgs } from "../../src/skill-eval.ts";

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
