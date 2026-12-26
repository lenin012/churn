// Prints the @sf/sf timings recorded in merge test logs. It reads only
// <state dir>/projects/sf/orders/<slug>/merge/<commit>/test.log and the test
// sources at each logged commit (through git), and writes only to stdout.
//
//   node spikes/sf-tests/merge-timings.mjs <state dir> [--commit <commit>]... [--top <n>]
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { commit: { type: "string", multiple: true }, top: { type: "string", default: "25" } },
});
const [stateDir] = positionals;
if (!stateDir) throw new Error("give the state directory");

// The owner's measurement of @sf/sf on 2026-12-26, in seconds.
const OWNER_SF = 218;

const git = (...args) =>
  execFileSync("git", ["-C", import.meta.dirname, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

function parse(text) {
  const packages = {};
  let current;
  let repeating = false;
  for (const line of text.split("\n")) {
    const header = line.match(/^> (@sf\/[\w-]+)@\S+ test$/);
    if (header) {
      current = packages[header[1]] = { tests: [], files: [], counts: {} };
      repeating = false;
    } else if (!current) continue;
    // Node repeats every failure after this line.
    else if (line === "✖ failing tests:") repeating = true;
    else if (line.startsWith("ℹ ")) {
      const [, key, value] = line.split(" ");
      current.counts[key] = Number(value);
    } else if (!repeating) {
      const row = line.match(/^\s*([✔✖﹣]) (.*) \((\d+(?:\.\d+)?)ms\)(?: # .*)?$/);
      if (!row) continue;
      const entry = { mark: row[1], name: row[2], seconds: Number(row[3]) / 1000 };
      (/\.test\.ts$/.test(entry.name) ? current.files : current.tests).push(entry);
    }
  }
  return packages;
}

const STRING = /"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g;
const CALL = new RegExp(`(?<![.\\w])(?:test|it)(?:\\.\\w+)?\\(\\s*(?:${STRING.source}|([A-Za-z_]\\w*)\\s*,)`, "g");
const unescape = (s) => s.replace(/\\(.)/g, "$1");
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const sourceCache = new Map();
/** How each test file of a commit names its tests, or undefined if git lacks the commit. */
function sources(commit) {
  if (sourceCache.has(commit)) return sourceCache.get(commit);
  let found;
  try {
    const paths = git("ls-tree", "-r", "--name-only", "--full-tree", commit, "--", "packages/sf/test")
      .split("\n")
      .filter((p) => p.endsWith(".test.ts"));
    found = paths.map((path) => {
      const text = git("show", `${commit}:${path}`);
      const file = { file: path.slice("packages/sf/test/".length), literal: new Set(), templates: [], table: new Set() };
      for (const [, double, single, template, identifier] of text.matchAll(CALL)) {
        if (identifier) {
          // The name comes from a table: any string of the file may be it.
          for (const m of text.matchAll(STRING)) file.table.add(unescape(m[1] ?? m[2] ?? m[3]));
        } else if (template?.includes("${")) {
          const parts = template.split(/\$\{[^}]*\}/).map((p) => escapeRegExp(unescape(p)));
          file.templates.push(new RegExp(`^${parts.join(".+")}$`));
        } else file.literal.add(unescape(double ?? single ?? template));
      }
      return file;
    });
  } catch {
    found = undefined;
  }
  sourceCache.set(commit, found);
  return found;
}

function filesOf(name, files) {
  let found = files.filter((f) => f.literal.has(name));
  if (!found.length) found = files.filter((f) => f.table.has(name) || f.templates.some((t) => t.test(name)));
  return found.map((f) => f.file);
}

const ordersDir = join(stateDir, "projects/sf/orders");
const runs = [];
for (const slug of readdirSync(ordersDir).sort()) {
  const mergeDir = join(ordersDir, slug, "merge");
  if (!existsSync(mergeDir)) continue;
  for (const commit of readdirSync(mergeDir).sort()) {
    const path = join(mergeDir, commit, "test.log");
    if (!existsSync(path)) continue;
    const packages = parse(readFileSync(path, "utf8"));
    const sf = packages["@sf/sf"];
    if (!sf) continue;
    const files = sources(commit);
    for (const t of sf.tests) t.files = files ? filesOf(t.name, files) : [];
    runs.push({
      commit,
      path,
      slug,
      mtime: statSync(path).mtime,
      sf,
      available: files !== undefined,
      // Six other packages and @sf/sf, each as its own reported duration.
      packages: Object.keys(packages).length,
      suite: Object.values(packages).reduce((sum, p) => sum + (p.counts.duration_ms ?? NaN) / 1000, 0),
      elapsed: (sf.counts.duration_ms ?? NaN) / 1000,
      summed: sf.tests.reduce((sum, t) => sum + t.seconds, 0),
      mapped: sf.tests.filter((t) => t.files.length === 1).length,
      ambiguous: sf.tests.filter((t) => t.files.length > 1),
      unmapped: sf.tests.filter((t) => t.files.length === 0),
    });
  }
}
runs.sort((a, b) => a.mtime - b.mtime);
if (!runs.length) throw new Error(`no @sf/sf section in any merge test log under ${ordersDir}`);

const s = (n) => (Number.isFinite(n) ? n.toFixed(3) : "n/a");
const date = (d) => d.toISOString().slice(0, 19) + "Z";
const table = (head, rows) =>
  console.log([head, head.map(() => "---"), ...rows].map((r) => `| ${r.join(" | ")} |`).join("\n") + "\n");
const cell = (text) => text.replaceAll("|", "\\|");

console.log(`## Runs (${runs.length})\n`);
console.log(`Logs are ${ordersDir}/<order>/merge/<commit>/test.log. The date is the log's mtime, a proxy for the run date.\n`);
table(
  ["commit", "mtime (UTC)", "order", "tests", "pass", "fail", "cancelled", "skipped", "todo", "rows", "mapped", "ambiguous", "unmapped", "file durations", "@sf/sf elapsed s", "summed tests s", "packages", "sum of package s"],
  runs.map((r) => [r.commit, date(r.mtime), r.slug, ...["tests", "pass", "fail", "cancelled", "skipped", "todo"].map((k) => r.sf.counts[k]), r.sf.tests.length, r.mapped, r.ambiguous.length, r.unmapped.length, r.sf.files.length, s(r.elapsed), s(r.summed), r.packages, s(r.suite)]),
);

const unavailable = runs.filter((r) => !r.available);
console.log(`Unavailable commits: ${unavailable.length}${unavailable.map((r) => ` ${r.commit}`).join("")}`);
const mismatched = runs.filter((r) => r.sf.tests.length !== r.sf.counts.tests);
console.log(`Runs whose rows differ from the recorded test count: ${mismatched.length}${mismatched.map((r) => ` ${r.commit}`).join("")}`);
const total = (f) => runs.reduce((sum, r) => sum + f(r), 0);
console.log(
  `All runs: recorded ${total((r) => r.sf.counts.tests)}, rows ${total((r) => r.sf.tests.length)} = mapped ${total((r) => r.mapped)} + ambiguous ${total((r) => r.ambiguous.length)} + unmapped ${total((r) => r.unmapped.length)}\n`,
);
for (const kind of ["ambiguous", "unmapped"])
  for (const r of runs)
    for (const t of r[kind]) console.log(`- ${kind}: ${r.commit} "${t.name}" ${s(t.seconds)} s ${t.files.join(", ")}`);

const nearest = runs.reduce((a, b) => (Math.abs(b.elapsed - OWNER_SF) < Math.abs(a.elapsed - OWNER_SF) ? b : a));
const chosen = values.commit ?? [...new Set([nearest.commit, runs.at(-1).commit])];
for (const commit of chosen) {
  const run = runs.find((r) => r.commit === commit);
  if (!run) throw new Error(`no run of ${commit}`);
  console.log(`\n## Run ${commit}\n`);
  console.log(`Log: ${run.path}`);
  console.log(`mtime ${date(run.mtime)}; @sf/sf elapsed ${s(run.elapsed)} s; summed tests ${s(run.summed)} s; sum of ${run.packages} packages ${s(run.suite)} s.\n`);

  const byFile = new Map();
  for (const t of run.sf.tests) {
    const file = t.files.length === 1 ? t.files[0] : t.files.length ? "(ambiguous)" : "(unmapped)";
    byFile.set(file, [...(byFile.get(file) ?? []), t]);
  }
  const recorded = (file) => run.sf.files.find((f) => f.name.endsWith(file));
  console.log("### Per file\n");
  table(
    ["file", "tests", "summed test s", "recorded file s", "slowest test s", "tests over 5 s"],
    [...byFile]
      .map(([file, tests]) => [file, tests, tests.reduce((sum, t) => sum + t.seconds, 0)])
      .sort((a, b) => b[2] - a[2])
      .map(([file, tests, sum]) => [file, tests.length, s(sum), recorded(file) ? s(recorded(file).seconds) : "not recorded", s(Math.max(...tests.map((t) => t.seconds))), tests.filter((t) => t.seconds > 5).length]),
  );

  const slowest = [...run.sf.tests].sort((a, b) => b.seconds - a.seconds);
  const top = slowest.slice(0, Number(values.top));
  console.log(`### Slowest ${top.length} tests\n`);
  table(["#", "s", "file", "test"], top.map((t, i) => [i + 1, s(t.seconds), t.files.join(", ") || "(unmapped)", cell(t.name)]));
  const share = (rows) => rows.reduce((sum, t) => sum + t.seconds, 0);
  console.log(
    `${slowest.filter((t) => t.seconds > 5).length} tests take over 5 s. The slowest 22 sum to ${s(share(slowest.slice(0, 22)))} s, ${((100 * share(slowest.slice(0, 22))) / run.summed).toFixed(1)} % of the summed test time.`,
  );
}
