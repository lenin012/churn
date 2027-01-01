// How the tests read a brief.
import assert from "node:assert/strict";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { briefSections } from "@churn/journal";

const reference: string[] = briefSections.slice(briefSections.findIndex(([id]) => id === "goal")).map(([, heading]) => heading);

/**
 * That the contents come first and are right about every section, and that the sections are exactly the expected ones,
 * in the order of the schema.
 */
export function assertLayout(brief: string, expected: string[]): void {
  const head = /^# Attempt \S+\n\n(?:This brief is (\d+) bytes in UTF-8\. .+\n\n)?## Contents\n\n/.exec(brief);
  assert.ok(head, brief);
  if (head[1] !== undefined) assert.equal(Number(head[1]), Buffer.byteLength(brief), brief);
  const lines = brief.split("\n");
  const start = brief.indexOf("## Contents");
  const contents = brief.slice(start, brief.indexOf("\n## ", start));
  const rows = [...contents.matchAll(/^- (.+): lines (\d+)-(\d+), (\d+) bytes$/gm)];
  const headings = rows.map((row) => row[1]!);
  assert.deepEqual(headings, expected, brief);
  assert.deepEqual(headings, briefSections.map(([, heading]) => heading as string).filter((heading) => headings.includes(heading)), brief);
  const texts = rows.map(([, heading, first, last, bytes]) => {
    const text = lines.slice(Number(first) - 1, Number(last)).join("\n");
    assert.ok(text.startsWith(`## ${heading}\n\n`), `${heading} at line ${first}:\n${brief}`);
    assert.equal(Buffer.byteLength(text), Number(bytes), `${heading}:\n${brief}`);
    return text;
  });
  // The ranges and the blank lines between them are the whole brief after its contents.
  assert.ok(brief.endsWith(`${contents}\n${texts.join("\n\n")}\n`), brief);
  const report = headings.indexOf("Report");
  assert.ok(report >= 0 && headings.every((heading, i) => !reference.includes(heading) || i > report), brief);
}

/** Each reference file that a brief names: that it names it once, and that it is a plain file of its run folder. */
export function referencesOf(brief: string): { path: string; content: Buffer }[] {
  const paths = [...brief.matchAll(/`(\/[^`\n]*\/references\/[^`\n]+)`/g)].map((match) => match[1]!);
  assert.deepEqual(paths, [...new Set(paths)], brief);
  return paths.map((path) => {
    assert.ok(lstatSync(path).isFile(), path);
    const run = realpathSync(dirname(dirname(path)));
    assert.ok(existsSync(join(run, "brief.md")), path);
    assert.equal(realpathSync(path), join(run, "references", basename(path)), path);
    return { path, content: readFileSync(path) };
  });
}

/** The text of a brief's section, up to the next `## ` line. */
export function sectionOf(brief: string, heading: string): string {
  const mark = `\n## ${heading}\n`;
  const at = brief.indexOf(mark);
  assert.notEqual(at, -1, `no section "${heading}" in:\n${brief}`);
  const text = brief.slice(at + mark.length);
  const end = text.indexOf("\n## ");
  return end < 0 ? text : text.slice(0, end);
}
