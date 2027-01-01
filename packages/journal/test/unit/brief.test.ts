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

test("with what was moved, a brief states its size in bytes, and its line ranges still hold", () => {
  const render = (assignment: string, moved?: string) =>
    renderBrief({ attemptId: "health/reviewer/1", sections: { assignment, goal: "é 🎉\nmore" }, moved });
  const stated = (brief: string) => Number(/^# .+\n\nThis brief is (\d+) bytes in UTF-8\. /.exec(brief)![1]);

  const plain = render("Do é.");
  assert.doesNotMatch(plain, /This brief is/);
  for (const [moved, account] of [
    ["1 plan (5 bytes)", "Moved to files in the run folder: 1 plan (5 bytes)."],
    ["", "Nothing was moved to files."],
  ] as const) {
    const brief = render("Do é.", moved);
    const line = `This brief is ${Buffer.byteLength(brief)} bytes in UTF-8. ${account}\n\n`;
    assert.ok(brief.startsWith(`# Attempt health/reviewer/1\n\n${line}## Contents\n`), brief);
    for (const { heading, bytes, text } of contentsRows(brief)) {
      assert.ok(text.startsWith(`## ${heading}\n\n`), brief);
      assert.equal(Buffer.byteLength(text), bytes, heading);
    }
    // Apart from that line and the ranges, it is the brief without it.
    const ranges = /lines \d+-\d+/g;
    assert.equal(brief.replace(line, "").replace(ranges, ""), plain.replace(ranges, ""));
  }

  // Around the size that needs one digit more.
  const base = Buffer.byteLength(render("x", ""));
  const digits = new Set<number>();
  for (let size = 9_980; size < 10_020; size++) {
    const brief = render("x".repeat(size - base), "");
    assert.equal(stated(brief), Buffer.byteLength(brief));
    digits.add(String(stated(brief)).length);
  }
  assert.deepEqual([...digits], [4, 5]);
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
  assert.match(brief, /Ending your turn ends your attempt\. If you started a command in the background, wait for it in the foreground before you report\./);
  assert.match(brief, /one or two sentences total about what cost real time/);
  assert.match(brief, /`BLOCKED_BY:`, `WORKED_AROUND:`, and `WISH:`\. Omit unused lines/);
  assert.match(brief, /Put the outcome alone on its last line/);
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

test("feedback lines are removed and the last nonblank values are kept in label order", () => {
  const report = readReport("Done.\nWISH: distinctive marker\nBLOCKED_BY: first\nWORKED_AROUND: workaround\nBLOCKED_BY:  later  \nBLOCKED_BY:   \nWISH: \nCOMMIT: feat: done\nOUTCOME: done");
  assert.deepEqual(report, { outcome: "done", commit: "feat: done", summary: "Done.", feedback: "BLOCKED_BY: later\nWORKED_AROUND: workaround\nWISH: distinctive marker" });
  const brief = renderBrief({ attemptId: "next/reviewer/1", sections: { earlierReports: report.summary } });
  assert.doesNotMatch(brief, /distinctive marker/);
  assert.deepEqual(readReport("WISH: more time\nOUTCOME: done"), { outcome: "done", summary: "", feedback: "WISH: more time" });
  assert.deepEqual(readReport("WISH:  \nOUTCOME: done"), { outcome: "done", summary: "" });
  assert.deepEqual(readReport("Text\nBLOCKED_BY: private\nOUTCOME: unknown"), { summary: "Text\nOUTCOME: unknown" });
  assert.deepEqual(readReport("WISH: idea\nCOMMIT: x\nOUTCOME: approve", { approve: "Fine" }), { outcome: "approve", commit: "x", summary: "", feedback: "WISH: idea" });
});

test("feedback is limited to 600 Unicode code points including labels and separators", () => {
  const report = readReport(`BLOCKED_BY: ${"😀".repeat(580)}\nWISH: ${"🎉".repeat(30)}\nOUTCOME: done`);
  const expected = Array.from(`BLOCKED_BY: ${"😀".repeat(580)}\nWISH: ${"🎉".repeat(30)}`).slice(0, 600).join("");
  assert.equal(report.feedback, expected);
  assert.equal(Array.from(report.feedback!).length, 600);
});

test("feedback values can contain non-LF line separators", () => {
  for (const separator of ["\r", "\u2028", "\u2029"]) {
    assert.deepEqual(readReport(`WISH: first${separator}second\nOUTCOME: done`),
      { outcome: "done", summary: "", feedback: `WISH: first${separator}second` });
  }
});
