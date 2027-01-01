import { strict as assert } from "node:assert";
import { test } from "node:test";
import { renderBrief } from "@churn/journal";
import { attemptBriefSections } from "../../src/start.ts";

test("Codex briefs explain how to collect check verdicts", () => {
  const render = (harness: string, checks: string[], note?: string) => renderBrief({
    attemptId: "test",
    sections: attemptBriefSections({ assignment: "Do the work.", note }, harness, checks),
  });
  const brief = render("codex", ["typecheck"], "Existing note.");
  assert.match(brief, /## Note\n\nExisting note\.\n\nChecks can take many minutes/);
  assert.match(brief, /progress reply without a verdict is expected/);
  assert.match(brief, /no reason to cancel the check or report failure/);
  assert.match(brief, /Repeat the same tool arguments until a verdict arrives/);
  assert.doesNotMatch(render("codex", []), /Checks can take many minutes/);
  assert.doesNotMatch(render("claude-code", ["typecheck"]), /Checks can take many minutes/);
});
