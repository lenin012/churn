import assert from "node:assert/strict";
import { test } from "node:test";
import { repeatReviewSection } from "../../src/review.ts";

const commit = "a".repeat(40);
const head = "b".repeat(40);
const summary = "a.ts:1 is wrong.\n```ts\nconst x = 1;\n```\n  - and $HOME";

test("a repeat review gets the previous report word for word, inside a longer fence", () => {
  const section = repeatReviewSection({ summary, commit, head, diff: "diff --git a/a.ts b/a.ts\n+x\n" });
  assert.ok(section.includes(`\n\`\`\`\`\n${summary}\n\`\`\`\`\n`), section);
  assert.ok(section.indexOf("## The previous review") < section.indexOf("## The fix diff"));
  assert.ok(section.includes(commit) && section.includes(head), section);
  assert.ok(section.includes("\n```diff\ndiff --git a/a.ts b/a.ts\n+x\n```"), section);
});

test("an empty fix diff is said to be empty", () => {
  const section = repeatReviewSection({ summary, commit, head, diff: "" });
  assert.ok(section.includes(`Nothing changed between \`${commit}\` and \`${head}\`.`), section);
});

test("a fix diff without a baseline is said to be unavailable", () => {
  const known = repeatReviewSection({ summary, commit, head });
  assert.ok(known.includes(commit), known);
  assert.match(known, /The fix diff is unavailable/);
  const unknown = repeatReviewSection({ summary, commit: null, head });
  assert.match(unknown, /The commit that it read is not recorded\./);
  assert.match(unknown, /The fix diff is unavailable/);
});
