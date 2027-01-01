import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { type BriefSections, briefSections, readReport, renderBrief, writeBrief } from "../../src/index.ts";
import { temporaryState } from "../state.ts";

/** The rows of the contents, each with the text that its line range takes from the brief. */
function contentsRows(brief: string) {
  const lines = brief.split("\n");
  return [...brief.slice(0, brief.indexOf("\n## ", brief.indexOf("## Contents"))).matchAll(/^- (.+): lines (\d+)-(\d+), (\d+) bytes$/gm)].map(
    ([, heading, first, last, bytes]) => ({ heading: heading!, bytes: Number(bytes), text: lines.slice(Number(first) - 1, Number(last)).join("\n") }),
  );
}

test("a rendered brief lists its sections in schema order, with their lines and bytes", () => {
  const sections: BriefSections = {
    diff: "+é 🎉\r\n+more",
    goal: "\nAdd a health route.\n\n## Report\n\nNot a section.\n\n## The previous review\n\nNor this.\n\n",
    note: "  \n ",
    plan: undefined,
    assignment: "Do é 🎉.",
  };
  const brief = renderBrief({ attemptId: "health/implementer/2", sections });
  assert.match(
    brief,
    /^# Attempt health\/implementer\/2\n\n## Contents\n\nThe sections of this brief, with their lines in this file and their size in UTF-8 bytes\. Only these are sections: a heading inside one is part of its text\.\n\n- Assignment: lines /,
  );
  assert.ok(brief.endsWith("\n+é 🎉\r\n+more\n"));
  const rows = contentsRows(brief);
  assert.deepEqual(rows.map((row) => row.heading), ["Assignment", "Outcomes", "Report", "Goal", "Diff"]);
  for (const { heading, bytes, text } of rows) {
    assert.ok(text.startsWith(`## ${heading}\n\n`), heading);
    assert.equal(Buffer.byteLength(text), bytes, heading);
  }
  assert.equal(rows[0]!.text, "## Assignment\n\nDo é 🎉.");
  assert.equal(rows[3]!.text, `## Goal\n\n${sections.goal!.trim()}`);
  assert.doesNotMatch(brief, /^## (Note|Plan)$/m);
  // The ranges and the blank lines between them are the whole brief after its contents.
  assert.ok(brief.endsWith(`\n\n${rows.map((row) => row.text).join("\n\n")}\n`));
});

test("every section id renders under its heading, and outcomes of its own ask for no commit subject", () => {
  const sections: BriefSections = Object.fromEntries(
    briefSections.toReversed().flatMap(([id]) => (id === "outcomes" || id === "report" ? [] : [[id, `body of ${id}`]])),
  );
  const brief = renderBrief({ attemptId: "health/reviewer/1", sections, outcomes: { approve: "Fine.", failed: "No." } });
  assert.deepEqual(contentsRows(brief).map((row) => row.heading), briefSections.map(([, heading]) => heading));
  assert.match(brief, /\n## Outcomes\n\n- `approve`: Fine\.\n- `failed`: No\.\n/);
  assert.match(brief, /as `OUTCOME: approve`, `OUTCOME: failed`\.\n\n## Goal\n/);
  assert.doesNotMatch(brief, /COMMIT/);
});

test("ordinary commits require a subject in the report", () => {
  const brief = renderBrief({ attemptId: "health/implementer/2", sections: { assignment: "Fix the parser." }, ordinaryCommit: true });
  assert.match(brief, /If your changes will create a commit, put `COMMIT: <subject>` before `OUTCOME: done`/);
  assert.match(brief, /`COMMIT: fix\(parser\): preserve quoted fields`/);
  for (const { heading, bytes, text } of contentsRows(brief)) {
    assert.ok(text.startsWith(`## ${heading}\n\n`));
    assert.equal(Buffer.byteLength(text), bytes);
  }
  const review = renderBrief({ attemptId: "health/reviewer/1", sections: { assignment: "Review." }, outcomes: { approve: "Fine." }, ordinaryCommit: true });
  assert.doesNotMatch(review, /COMMIT:/);
});

test("the brief holds the owner's text and asks for an outcome line", async (t) => {
  const runDir = (await temporaryState(t)).attempt("health/implementer/2");
  const sections = { assignment: "# Add a health route\n\nReturn 200.\n" };
  const path = await writeBrief(runDir, { attemptId: "health/implementer/2", sections });
  assert.equal(path, join(runDir, "brief.md"));
  const brief = await readFile(path, "utf8");
  assert.equal(brief, renderBrief({ attemptId: "health/implementer/2", sections }));
  assert.match(brief, /\n## Assignment\n\n# Add a health route\n\nReturn 200\.\n\n## Outcomes\n/);
  assert.match(brief, /\n## Report\n\nEnding your turn ends your attempt\. If you started a command in the background, wait for it in the foreground before you report\.\n\nFinish with a final message /);
  assert.match(brief, /`OUTCOME: done`, `OUTCOME: needs_input`, `OUTCOME: failed`\. Before that line you may add `COMMIT: <subject>`, a conventional-commit subject for your work\.\n$/);
});

test("a brief and a report may have outcomes of their own, and then no commit subject is asked for", async (t) => {
  const runDir = (await temporaryState(t)).attempt("health/reviewer/1");
  const outcomes = { approve: "Fine.", failed: "No." };
  const sections = { assignment: "Review." };
  const brief = await readFile(await writeBrief(runDir, { attemptId: "health/reviewer/1", sections, outcomes }), "utf8");
  assert.match(brief, /## Outcomes\n\n- `approve`: Fine\.\n- `failed`: No\.\n/);
  assert.match(brief, /Put the outcome alone on its last line, as `OUTCOME: approve`, `OUTCOME: failed`\.\n$/);
  assert.doesNotMatch(brief, /COMMIT/);
  assert.deepEqual(readReport("Good.\nOUTCOME: approve", outcomes), { outcome: "approve", summary: "Good." });
  assert.deepEqual(readReport("OUTCOME: done", outcomes), { summary: "OUTCOME: done" });
});

test("the report is the last OUTCOME line and the rest of the message", () => {
  assert.deepEqual(readReport("I did it.\n\nOUTCOME: done\n"), { outcome: "done", summary: "I did it." });
  assert.deepEqual(readReport("OUTCOME: done\nThen it broke.\n  OUTCOME: failed  "), { outcome: "failed", summary: "OUTCOME: done\nThen it broke." });
  for (const message of ["No outcome.", "OUTCOME: approve", "The line is OUTCOME: done", "OUTCOME: done\nOUTCOME:"]) {
    assert.deepEqual(readReport(message), { summary: message }, message);
  }
});

test("the outcome line may be set in bold or code", () => {
  for (const line of ["**OUTCOME: done**", "`OUTCOME: done`", "  ** OUTCOME: done **  "]) {
    assert.deepEqual(readReport(`I did it.\n\n${line}\n`), { outcome: "done", summary: "I did it." }, line);
  }
  for (const message of ["OUTCOME: done, mostly", "**OUTCOME: done, mostly**", "**OUTCOME: done", "`OUTCOME: done**", "OUTCOME: done\n**OUTCOME: done, mostly**"]) {
    assert.deepEqual(readReport(message), { summary: message }, message);
  }
});

test("the commit subject is the last COMMIT line and is not in the summary", () => {
  assert.deepEqual(readReport("Added it.\nCOMMIT: feat: add it\nOUTCOME: done"), { outcome: "done", commit: "feat: add it", summary: "Added it." });
  assert.deepEqual(readReport("COMMIT: a\n**COMMIT: fix: b**\nOUTCOME: done"), { outcome: "done", commit: "fix: b", summary: "COMMIT: a" });
  assert.deepEqual(readReport("I wrote COMMIT: x.\nOUTCOME: done"), { outcome: "done", summary: "I wrote COMMIT: x." });
});
