import assert from "node:assert/strict";
import { test } from "node:test";
import { shape, type Match } from "../curator.ts";

const limits = { files: 8, lines: 4, names: 40 };
const inFile = (file: string, count: number): Match[] =>
  Array.from({ length: count }, (_, i) => ({ file, line: i + 1, text: "hit" }));
/** `count` files, f00 with the most matching lines. */
const files = (count: number) =>
  Array.from({ length: count }, (_, i) => inFile(`f${String(i).padStart(2, "0")}.ts`, count - i)).flat();
const headers = (text: string) => text.split("\n").slice(0, -1).filter((line) => !line.startsWith("  "));

test("no match is one line", () => {
  assert.equal(shape([], limits), "No match.");
});

test("files are ranked by their matching lines, and nothing left out is not mentioned", () => {
  assert.equal(
    shape([...inFile("a.ts", 1), ...inFile("b.ts", 2)], limits),
    "b.ts (2)\n  1: hit\n  2: hit\na.ts (1)\n  1: hit\nMatching lines: 3. Files: 2.",
  );
});

test("test files rank after every other file", () => {
  const matches = [
    ...inFile("test/a.ts", 4),
    ...inFile("b.test.ts", 3),
    ...inFile("p/test/c.ts", 2),
    ...inFile("latest/d.ts", 1),
  ];
  assert.deepEqual(headers(shape(matches, limits)), [
    "latest/d.ts (1)",
    "test/a.ts (4)",
    "b.test.ts (3)",
    "p/test/c.ts (2)",
  ]);
});

test("a shown file has its first 4 lines", () => {
  assert.equal(
    shape(inFile("a.ts", 5), limits),
    "a.ts (5)\n  1: hit\n  2: hit\n  3: hit\n  4: hit\n" +
      "Matching lines: 5. Files: 1. A narrower pattern, path or glob shows more.",
  );
});

test("files after the first 8 are named with their counts only", () => {
  const lines = shape(files(12), limits).split("\n");
  assert.deepEqual(lines.slice(-5, -1), ["f08.ts (4)", "f09.ts (3)", "f10.ts (2)", "f11.ts (1)"]);
  assert.equal(lines.filter((line) => line.startsWith("  ")).length, 8 * 4);
  assert.match(lines.at(-1)!, /Files: 12\. A narrower/);
});

test("at most 40 names follow", () => {
  const text = shape(files(50), limits);
  assert.equal(headers(text).length, 8 + 40);
  assert.ok(text.includes("f47.ts"));
  assert.ok(!text.includes("f48.ts"));
  assert.match(text, /Matching lines: 1275\. Files: 50\. A narrower/);
});
