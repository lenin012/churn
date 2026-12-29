// The design check of Churn Studio (herdr-app/DESIGN.md). Run it inside the repository:
//   node herdr-app/test/check-layout.mjs                          the design rules, and the evidence if CHURN_EVIDENCE is set
//                                                                 and the factory has a render stage, or no layout review
//   node herdr-app/test/check-layout.mjs screens <plan>           prints the plan's screens and their mockups
//   node herdr-app/test/check-layout.mjs record <plan> <dir>      writes <dir>/manifest.json for the screenshots in <dir>
// A plan is a text file, or an attempt-result.json whose summary is read. It holds one block:
//   ```screens
//   factory-overview = churn-studio-brand/02 Factory overview.png
//   ```
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

const NO_COLOR = "#00000000";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const git = (...args) =>
  execFileSync("git", ["-c", "core.quotePath=false", ...args], { encoding: "utf8", maxBuffer: Infinity, stdio: "pipe" });
const root = git("rev-parse", "--show-toplevel").trim();
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const source = () => git("rev-parse", "HEAD:herdr-app").trim();

const isFile = (path) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** The screens of the plan, as `{ name, reference }` with the mockup's path from the repository root. */
function readPlan(plan) {
  let text = readFileSync(plan, "utf8");
  if (plan.endsWith(".json")) text = String(JSON.parse(text).summary ?? "");
  const blocks = [...text.matchAll(/^[ \t]*```screens[ \t]*\r?\n([\s\S]*?)^[ \t]*```[ \t]*\r?$/gm)];
  if (blocks.length !== 1) throw new Error(`${plan} has ${blocks.length ? "more than one" : "no"} screens block`);
  const screens = [];
  for (const line of blocks[0][1].split("\n").map((line) => line.trim()).filter(Boolean)) {
    const [, name, reference] = /^([a-z0-9][a-z0-9-]*)\s*=\s*(.+)$/.exec(line) ?? [];
    if (!name) throw new Error(`not a line of the screens block: ${line}`);
    if (screens.some((screen) => screen.name === name)) throw new Error(`screen ${name} is mapped twice`);
    const path = relative(root, resolve(root, reference));
    if (path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path) || !isFile(join(root, path))) {
      throw new Error(`screen ${name}: the mockup ${reference} does not exist in the repository`);
    }
    screens.push({ name, reference });
  }
  if (!screens.length) throw new Error(`${plan} maps no screen`);
  return screens;
}

/** The bytes of a screenshot, or why it is none. */
function screenshot(file) {
  if (!isFile(file)) return { problem: `${file} is missing` };
  const bytes = readFileSync(file);
  if (!bytes.length) return { problem: `${file} is empty` };
  if (!bytes.subarray(0, PNG.length).equals(PNG)) return { problem: `${file} is not a PNG` };
  return { bytes };
}

function record(plan, dir) {
  const items = readPlan(plan).map(({ name, reference }) => {
    const file = `${name}.png`;
    const { bytes, problem } = screenshot(join(dir, file));
    if (problem) throw new Error(`screen ${name}: ${problem}`);
    return { name, file, reference, sha256: sha256(bytes), referenceSha256: sha256(readFileSync(join(root, reference))) };
  });
  writeFileSync(join(dir, "manifest.json"), `${JSON.stringify({ source: source(), items }, null, 2)}\n`);
  console.log(`recorded ${items.length} screens in ${join(dir, "manifest.json")}`);
}

const hasMain = () => {
  try {
    git("rev-parse", "--verify", "--quiet", "main^{commit}");
    return true;
  } catch {
    return false;
  }
};

/**
 * The lines of Studio code added since the merge base with main, uncommitted and untracked ones too.
 * A copy with no main, such as a runtime release, is one commit with no branch work: only the latter two count.
 */
function addedLines() {
  const isView = (file) => file.endsWith(".js") && !file.endsWith(".test.js");
  const added = [];
  const base = hasMain() ? git("merge-base", "HEAD", "main").trim() : "HEAD";
  const diff = git("diff", "--unified=0", "--no-color", "--no-ext-diff", "--no-textconv", "--find-renames",
    "--src-prefix=a/", "--dst-prefix=b/", base, "--", ":(top)herdr-app/mods");
  let file, line, hunk = false;
  for (const text of diff.split("\n")) {
    if (text.startsWith("diff --git ")) hunk = false;
    else if (text.startsWith("@@")) {
      hunk = true;
      line = Number(/\+(\d+)/.exec(text)[1]);
    } else if (!hunk && text.startsWith("+++ ")) file = text.slice(6).replace(/\t$/, "");
    else if (hunk && text.startsWith("+")) added.push({ file, line: line++, text: text.slice(1) });
  }
  const untracked = git("ls-files", "--others", "--exclude-standard", "--full-name", "-z", "--", ":(top)herdr-app/mods");
  for (const file of untracked.split("\0").filter(Boolean)) {
    readFileSync(join(root, file), "utf8").split("\n").forEach((text, i) => added.push({ file, line: i + 1, text }));
  }
  return added.filter(({ file }) => isView(file));
}

function rawColors() {
  return addedLines()
    .filter(({ text }) => !text.trimStart().startsWith("//"))
    .flatMap(({ file, line, text }) =>
      [...text.matchAll(/["'`](#[0-9a-fA-F]{3,8})["'`]/g)]
        .filter(([, color]) => color !== NO_COLOR)
        .map(([, color]) => `${file}:${line}: raw color ${color}; take it from theme()`));
}

/** What keeps the evidence in `dir` from showing the planned screens of the committed `herdr-app`. */
function evidenceProblems(dir, plan) {
  if (!plan) return ["CHURN_EVIDENCE is set, and CHURN_PLAN is not"];
  const screens = readPlan(plan);
  const manifestPath = join(dir, "manifest.json");
  if (!isFile(manifestPath)) return [`no manifest at ${manifestPath}`];
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const items = Array.isArray(manifest.items) ? manifest.items : [];
  const problems = [];
  const stale = manifest.source !== source();
  for (const { name, reference } of screens) {
    const found = items.filter((item) => item.name === name);
    if (found.length !== 1) {
      problems.push(`screen ${name} is ${found.length ? "in the manifest twice" : "missing from the manifest"}`);
      continue;
    }
    const [item] = found;
    if (stale) problems.push(`screen ${name} is stale: herdr-app has changed since it was recorded`);
    if (item.file !== `${name}.png`) problems.push(`screen ${name} is mismatched: its file is ${item.file}`);
    const { bytes, problem } = screenshot(join(dir, `${name}.png`));
    if (problem) problems.push(`screen ${name}: ${problem}`);
    else if (sha256(bytes) !== item.sha256) problems.push(`screen ${name} is stale: ${name}.png has changed`);
    if (item.reference !== reference) {
      problems.push(`screen ${name} is mismatched: recorded with ${item.reference}, planned with ${reference}`);
    } else if (sha256(readFileSync(join(root, reference))) !== item.referenceSha256) {
      problems.push(`screen ${name} is stale: the mockup ${reference} has changed`);
    }
  }
  for (const item of items) {
    if (!screens.some(({ name }) => name === item.name)) problems.push(`screen ${item.name} is not in the plan`);
  }
  return problems;
}

// Temporary, until the capture harness is removed (ADR 0111): the factory reviews the layout and renders nothing.
const renderless = () =>
  isFile(join(root, ".factory/stages/layout-review.md")) && !isFile(join(root, ".factory/stages/layout-render.md"));

function check() {
  const problems = rawColors();
  const dir = process.env.CHURN_EVIDENCE;
  if (dir === undefined) console.log("No evidence was asked for: CHURN_EVIDENCE is not set.");
  else if (renderless()) console.log("No evidence is checked: this factory has no render stage.");
  else problems.push(...evidenceProblems(dir, process.env.CHURN_PLAN));
  if (problems.length) throw new Error(problems.join("\n"));
  console.log("The layout check passed.");
}

const [mode, ...args] = process.argv.slice(2);
try {
  if (mode === undefined) check();
  else if (mode === "screens" && args.length === 1) {
    for (const { name, reference } of readPlan(args[0])) console.log(`${name} = ${reference}`);
  } else if (mode === "record" && args.length === 2) record(...args);
  else throw new Error("usage: check-layout.mjs [screens <plan> | record <plan> <evidence dir>]");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
