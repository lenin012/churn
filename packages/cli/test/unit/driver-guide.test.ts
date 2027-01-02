import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { pages, topics } from "../../src/driver-guide-pages.ts";
import { guideText } from "../../src/driver-guide.ts";
import { auditGuide, churnSpans, ownerOnly } from "../guide-usage.ts";

// Not an import: loading `main.ts` runs the command.
const main = readFileSync(new URL("../../src/main.ts", import.meta.url), "utf8");
const usage = /const usage = `(usage:[^`]*)`/.exec(main)![1]!;

test("the pages name every command of usage, and only what usage takes", () => {
  assert.deepEqual(auditGuide(usage, pages), { undocumented: [], unknown: [] });
});

test("the audit reports an added command, and a stale command and flag", () => {
  assert.deepEqual(auditGuide(`${usage}\n  churn brand-new <x>`, pages), { undocumented: ["brand-new"], unknown: [] });
  const stale = "`churn vanished <x>` and `churn merge <order id> --force`";
  assert.deepEqual(auditGuide(usage, { ...pages, stale }).unknown,
    ["stale: churn vanished <x>", "stale: churn merge <order id> --force"]);
  assert.deepEqual(auditGuide(usage, { ...pages, worker: "`churn rm <path>`" }).unknown,
    ["the exception rm is documented"]);
  assert.deepEqual(auditGuide(usage.replace("  churn rm <path>\n", ""), pages).unknown,
    ["the exception rm is not in usage"]);
});

test("each command that the driver never runs is marked", () => {
  assert.ok(ownerOnly("churn update --preview"));
  assert.ok(ownerOnly("churn worker-harness codex"));
  assert.ok(!ownerOnly("churn worker-harness"));
  assert.ok(!ownerOnly("churn release <order id>"));
  assert.ok(!ownerOnly("churn skill-eval <skill folder> --repo <path>"));
  const ownersWord = /^churn (merge|cancel|say|hold|release(?! cut)|retire-task|wake|move-state|order|start|curate (answer|hand-in|discard))( |$)/;
  let marked = 0;
  for (const [topic, text] of Object.entries(pages)) {
    for (const span of churnSpans(text).map((command) => `churn ${command}`)) {
      const mark = ownerOnly(span) ? "[owner only]" : ownersWord.test(span) ? "[owner's word]" : undefined;
      if (!mark) continue;
      marked++;
      for (const after of text.split(`\`${span}\``).slice(1)) assert.ok(after.startsWith(` ${mark}`), `${topic}: ${span}`);
      assert.match(text, /^Marks: \[owner only\] means/m, topic);
    }
  }
  assert.ok(marked > 20);
});

test("the index has one line for each topic, and every page is short", async () => {
  assert.deepEqual(topics.map(({ topic }) => topic), Object.keys(pages));
  const index = (await guideText(undefined)).split("\n");
  assert.ok(index.length <= 30);
  for (const { topic } of topics) assert.equal(index.filter((line) => line.startsWith(`- ${topic}: `)).length, 1, topic);
  for (const [topic, text] of Object.entries(pages)) {
    assert.equal(await guideText(topic), text);
    assert.ok(text.split("\n").length <= 80, topic);
    assert.ok(!text.endsWith("\n"), topic);
  }
});

test("an unknown topic is refused with the topic list", async () => {
  for (const topic of ["nothing-here", "constructor", "__proto__", ""]) {
    await assert.rejects(guideText(topic), (error: Error) => {
      assert.equal(error.message, `unknown topic; the topics are ${topics.map((entry) => entry.topic).join(", ")}`);
      return true;
    });
  }
});
