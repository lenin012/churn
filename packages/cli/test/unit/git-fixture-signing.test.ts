// The audited test fixtures turn off Git signing in each repository they make, before they commit there. A signer in
// the Git configuration of whoever runs the tests must not reach them.
//
// This reads source text, so it covers only the files listed below and the calls `git(...)` and
// `execFileSync("git", [...])`. It does not see:
// - a new test file that is not in the list;
// - commits made through other helper names, shell strings or the product;
// - the tag settings in release-update.test.ts, whose repository comes from sourceRepo;
// - a later change of the setting.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

type Expected = { setups: number; tags?: boolean; uncommitted?: string[] };
type Call = { start: number; end: number; repo: string; verb: string; rest: string[] };

const audited: Record<string, Expected> = {
  "unit/skill-eval-run.test.ts": { setups: 1 },
  "unit/skill-eval-input.test.ts": { setups: 5 },
  "unit/skill-eval-trials.test.ts": { setups: 3 },
  "unit/trial-check.test.ts": { setups: 1 },
  "unit/isolated-role-run.test.ts": { setups: 2 },
  "unit/release-runtime.test.ts": { setups: 4, tags: true },
  "unit/release-cut.test.ts": { setups: 3, tags: true },
  "rules/landing-01-15.test.ts": { setups: 1 },
  "rules/landing-16-30-fixtures.ts": { setups: 1 },
  "rules/orders-16-30.test.ts": { setups: 2, uncommitted: ["nested"] },
  "integration/driver.test.ts": { setups: 1 },
  "integration/driver-floor.test.ts": { setups: 1 },
  "integration/owner-console-evidence.test.ts": { setups: 1 },
  "env.ts": { setups: 1 },
  "release-env.ts": { setups: 1 },
};

const commits = ["commit", "merge", "tag", "rebase", "cherry-pick", "revert", "am"];

/** The source with comments and literals blanked, at the same offsets. The lone escape keeps nested templates paired. */
const mask = (source: string) => source.replace(
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|\\.|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`|(?<=(?:^|[(,=:[!&|?{};>]|\breturn)[ \t]*)\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*/gm,
  (found) => found.replace(/[^\n]/g, " "),
);

/** The items of the list that opens at `open`, and the offset after it closes. */
function list(source: string, masked: string, open: number) {
  const items: string[] = [];
  let depth = 0;
  let from = open + 1;
  let at = open;
  for (; at < masked.length; at++) {
    const char = masked[at]!;
    if ("([{".includes(char)) depth++;
    else if (")]}".includes(char)) depth--;
    if (depth === 0 || (depth === 1 && char === ",")) {
      const item = source.slice(from, at).trim();
      if (item) items.push(item);
      from = at + 1;
      if (depth === 0) break;
    }
  }
  return { items, end: at + 1 };
}

const literal = (item: string | undefined) => item?.match(/^"((?:\\.|[^"\\])*)"$/)?.[1];
const named = (item: string) => literal(item) ?? item;

/** The Git calls of one top-level block, each with the repository it acts on. */
function blockCalls(source: string, masked: string, from: number, to: number): Call[] {
  const block = masked.slice(from, to);
  const bound = source.slice(from, to).match(/"-C", ([\w.]+), \.\.\.args/)?.[1] ?? "";
  const loops = new Map([...block.matchAll(/for \(const (\w+) of \[([\w.]+(?:, [\w.]+)*)\]\)/g)]
    .map((loop) => [loop[1]!, loop[2]!.split(", ")]));
  const calls: Call[] = [];
  for (const match of block.matchAll(/(?<![\w.])(git|execFileSync)\(/g)) {
    const start = from + match.index;
    const outer = list(source, masked, start + match[0].length - 1);
    let args = outer.items;
    if (match[1] === "execFileSync") {
      if (literal(args[0]) !== "git" || !args[1]?.startsWith("[")) continue;
      args = list(source, masked, source.indexOf("[", start)).items;
      if (args.includes("...args")) continue;
    }
    let repo = bound;
    let next = 0;
    if (args[0] !== undefined && literal(args[0]) === undefined) {
      repo = args[0];
      next = 1;
    }
    for (; ["-C", "-c"].includes(literal(args[next]) ?? ""); next += 2) {
      if (literal(args[next]) === "-C") repo = named(args[next + 1]!);
    }
    const verb = literal(args[next]) ?? "";
    const rest = args.slice(next + 1);
    if (verb === "init") {
      const path = rest.find((item, i) => !literal(item)?.startsWith("-") && literal(rest[i - 1]) !== "-b");
      if (path) repo = named(path);
    }
    for (const each of loops.get(repo) ?? [repo]) calls.push({ start, end: outer.end, repo: each, verb, rest });
  }
  return calls;
}

/** The Git calls of each top-level block: the same name in two blocks is two repositories. */
function gitBlocks(source: string): Call[][] {
  const masked = mask(source);
  const starts = [0, ...[...masked.matchAll(/^[^\s})\]]/gm)].map((match) => match.index), source.length];
  return starts.slice(1).map((to, i) => blockCalls(source, masked, starts[i]!, to));
}

const setting = (call: Call) => call.verb === "config" ? literal(call.rest[0]) : undefined;
const turnsOff = (call: Call, key: string) => setting(call) === key && literal(call.rest[1]) === "false";

function signingProblems(file: string, source: string, { setups, tags, uncommitted = [] }: Expected): string[] {
  const keys = ["commit.gpgsign", ...(tags ? ["tag.gpgSign", "tag.forceSignAnnotated"] : [])];
  const problems: string[] = [];
  let found = 0;
  for (const calls of gitBlocks(source)) {
    for (const [i, init] of calls.entries()) {
      if (init.verb !== "init" || uncommitted.includes(init.repo)) continue;
      found++;
      const later = calls.slice(i + 1).filter((call) => call.repo === init.repo);
      const end = later.findIndex((call) => commits.includes(call.verb));
      const window = end < 0 ? later : later.slice(0, end);
      if (window.some((call) => setting(call) === "gpg.program" && call.rest.length > 1)) continue;
      for (const key of keys) {
        if (window.some((call) => turnsOff(call, key))) continue;
        problems.push(`${file}: repository ${init.repo || "(current folder)"} does not set ${key} to false before its first commit`);
      }
    }
  }
  if (found !== setups) problems.push(`${file}: found ${found} repository setups, expected ${setups}`);
  return problems;
}

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("the audited fixtures do not inherit signing", () => {
  assert.deepEqual(Object.entries(audited).flatMap(([file, expected]) => signingProblems(file, read(file), expected)), []);
});

test("removing any opt-out names its file", () => {
  for (const [file, expected] of Object.entries(audited)) {
    const source = read(file);
    const keys = ["commit.gpgsign", "tag.gpgSign", "tag.forceSignAnnotated"];
    // A call in a loop is listed once for each repository.
    const optOuts = new Map(gitBlocks(source).flat()
      .filter((call) => keys.some((key) => turnsOff(call, key)))
      .map((call) => [call.start, call.end]));
    assert.ok(optOuts.size > 0, file);
    for (const [start, end] of optOuts) {
      const problems = signingProblems(file, source.slice(0, start) + "0" + source.slice(end), expected);
      assert.ok(problems.length > 0, `${file}: ${source.slice(start, end)}`);
      for (const problem of problems) assert.ok(problem.startsWith(`${file}: `), problem);
    }
  }
});

const lines = (...text: string[]) => text.join("\n");
// The calls of one repository must share a block.
const block = (...body: string[]) => lines('test("a", () => {', ...body.map((line) => `  ${line}`), "});");
const missing = (repo: string, key = "commit.gpgsign") =>
  `a.ts: repository ${repo} does not set ${key} to false before its first commit`;
const problemsOf = (source: string, setups = 1, tags = false) => signingProblems("a.ts", source, { setups, tags });

test("a signer of the same repository is accepted", () => {
  assert.deepEqual(problemsOf(block(
    'git(dir, "init");',
    'git(dir, "config", "gpg.program", signer);',
    'git(dir, "commit", "-m", "x");',
  ), 1, true), []);
});

test("a signer or an opt-out of another repository does not count", () => {
  for (const key of ["commit.gpgsign", "gpg.program"]) {
    assert.deepEqual(problemsOf(lines(
      'test("two", () => {',
      '  git(a, "init");',
      '  git(b, "init");',
      `  git(b, "config", "${key}", "false");`,
      '  git(a, "commit");',
      "});",
    ), 2), [missing("a")]);
    assert.deepEqual(problemsOf(lines(
      'test("one", () => {',
      '  git(dir, "init");',
      '  git(dir, "commit");',
      "});",
      'test("other", () => {',
      '  git(dir, "init");',
      `  git(dir, "config", "${key}", "false");`,
      "});",
    ), 2), [missing("dir")]);
  }
});

test("an opt-out after the first commit does not count", () => {
  assert.deepEqual(problemsOf(block(
    'git(dir, "init");',
    'git(dir, "-c", "user.name=T", "commit");',
    'git(dir, "config", "commit.gpgsign", "false");',
  )), [missing("dir")]);
  assert.deepEqual(problemsOf(block(
    'git(dir, "init");',
    'git(dir, "config", "commit.gpgsign", "false");',
    'git(dir, "config", "tag.gpgSign", "false");',
    'git(dir, "tag", "v1.0.0");',
    'git(dir, "config", "tag.forceSignAnnotated", "false");',
  ), 1, true), [missing("dir", "tag.forceSignAnnotated")]);
});

test("an opt-out in a comment or a string does not count", () => {
  for (const mention of [
    '// git(dir, "config", "commit.gpgsign", "false");',
    '/* git(dir, "config", "commit.gpgsign", "false"); */',
    'note(\'git(dir, "config", "commit.gpgsign", "false")\');',
    'note(`git(dir, "config", "commit.gpgsign", "false")`);',
    'match(/git\\(dir, "config", "commit.gpgsign", "false"\\)/);',
  ]) {
    assert.deepEqual(problemsOf(block('git(dir, "init");', mention, 'git(dir, "commit");')), [missing("dir")], mention);
  }
});

test("a setup that the guard cannot find is a problem", () => {
  assert.deepEqual(problemsOf('run(dir, "init");'), ["a.ts: found 0 repository setups, expected 1"]);
});
