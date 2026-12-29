// How the tests read a brief.
import assert from "node:assert/strict";

/** The text of a brief's section, up to the next `## ` line. */
export function sectionOf(brief: string, heading: string): string {
  const mark = `\n## ${heading}\n`;
  const at = brief.indexOf(mark);
  assert.notEqual(at, -1, `no section "${heading}" in:\n${brief}`);
  const text = brief.slice(at + mark.length);
  const end = text.indexOf("\n## ");
  return end < 0 ? text : text.slice(0, end);
}
