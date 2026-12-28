// docs/adr has one file per number and an index row for each, checked on the commit that would land.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

/** The link target in the first cell of each row of the Index. */
function indexTargets(readme: string): string[] {
  const index = readme.split(/^## Index$/m)[1]?.split(/^## /m)[0] ?? "";
  return [...index.matchAll(/^\|\s*\[[^\]]*\]\(([^)]+)\)/gm)].map((match) => match[1]!);
}

function adrProblems(names: string[], readme: string): string[] {
  const decisions = names.filter((name) => /^\d{4}-.*\.md$/.test(name) && name !== "0000-adr-template.md");
  const targets = indexTargets(readme);
  const problems: string[] = [];
  for (const [number, files] of Map.groupBy(decisions, (name) => name.slice(0, 4))) {
    if (files.length < 2) continue;
    problems.push(
      `ADR number ${number} is used by ${files.join(" and ")}. Compare docs/adr/ with the default branch, ` +
        "give the order's own unlanded ADR the next unused number without reusing an earlier number, " +
        "update its index row and every link or mention in the order's changes, and never rename a landed ADR.",
    );
  }
  for (const target of targets) {
    if (!names.includes(target)) problems.push(`The index has a row for ${target}, which is not in docs/adr/.`);
  }
  for (const name of decisions) {
    if (!targets.includes(name)) problems.push(`${name} has no row in the index of docs/adr/README.md.`);
  }
  return problems;
}

const readmeFor = (...targets: string[]) =>
  ["## Index", "", "| ADR | Decision |", "|---|---|", ...targets.map((target) => `| [n](${target}) | x |`)].join("\n");

test("a matching index has no problems, and only first cells of the Index count", () => {
  const readme = [
    "[gone](0009-outside.md)",
    "## Index",
    "",
    "| ADR | Decision |",
    "|---|---|",
    "| [0001](0001-a.md) | after [gone](0008-second-cell.md) |",
    "",
    "## Later",
    "| [0007](0007-after.md) | x |",
  ].join("\n");
  assert.deepEqual(adrProblems(["0000-adr-template.md", "0001-a.md", "README.md"], readme), []);
});

test("a shared number is one problem that says how to repair it", () => {
  const names = ["0001-a.md", "0001-b.md"];
  const problems = adrProblems(names, readmeFor(...names));
  assert.equal(problems.length, 1);
  for (const part of [
    ...names,
    "Compare docs/adr/ with the default branch",
    "the order's own unlanded ADR",
    "the next unused number",
    "without reusing an earlier number",
    "update its index row",
    "every link or mention in the order's changes",
    "never rename a landed ADR",
  ]) {
    assert.ok(problems[0]!.includes(part), part);
  }
});

test("a row for an absent file is one problem that names it", () => {
  const problems = adrProblems(["0001-a.md"], readmeFor("0001-a.md", "0002-gone.md"));
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /0002-gone\.md/);
});

test("a file with no row is one problem that names it", () => {
  const problems = adrProblems(["0001-a.md", "0002-b.md"], readmeFor("0001-a.md"));
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /0002-b\.md/);
});

test("the decisions of this checkout match their index", () => {
  const directory = new URL("../../../../docs/adr/", import.meta.url);
  const names = readdirSync(directory);
  const readme = readFileSync(new URL("README.md", directory), "utf8");
  assert.ok(names.includes("0011-accounts-and-secrets.md"));
  assert.ok(indexTargets(readme).includes("0011-accounts-and-secrets.md"));
  const problems = adrProblems(names, readme);
  assert.deepEqual(problems, [], problems.join("\n"));
});
