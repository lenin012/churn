// Prints the @sf/sf timings recorded in merge test logs. It reads only
// <state dir>/projects/sf/orders/<slug>/merge/<commit>/test.log and the test
// sources at each logged commit (through git), and writes only to stdout.
//
//   node spikes/sf-tests/merge-timings.mjs <state dir> [--commit <commit>]... [--top <n>]
// With --model it prints the file scheduling model of step 5 instead of the tables.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { commit: { type: "string", multiple: true }, top: { type: "string", default: "25" }, model: { type: "boolean" } },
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

// --- Step 5: the model of Node's file scheduling ---

// Node 24 sorts the files and runs them in that order, availableParallelism() - 1 at once: 11 on 12 cores.
const SLOTS = 11;
// Seconds of a file outside its tests. Single-file runs of step 3: elapsed minus summed tests was 0.4 to 1.0.
const OVERHEAD = 0.7;
// Quiet single-file elapsed seconds of step 3, less OVERHEAD: the medians used to fit the contention.
const SINGLE = { "state.test.ts": 17.7 - OVERHEAD, "queue.test.ts": 29.9 - OVERHEAD, "conflict.test.ts": 32.6 - OVERHEAD };

const byName = ([x], [y]) => (x < y ? -1 : 1);
const longestFirst = ([, x], [, y]) => y - x;

/** Runs `files` ([name, work]) in name order in `slots` slots. With n files running, each takes 1 + a(n-1) as long. */
function simulate(files, slots = SLOTS, a = 0, order = byName) {
  const queue = [...files].sort(order).map(([name, work]) => ({ name, left: work }));
  const running = [];
  const spans = [];
  let t = 0;
  while (queue.length || running.length) {
    while (queue.length && running.length < slots) running.push({ ...queue.shift(), start: t });
    const slow = 1 + a * (running.length - 1);
    const step = Math.min(...running.map((f) => f.left));
    spans.push({ t, end: t + step * slow, n: running.length, names: running.map((f) => f.name) });
    t += step * slow;
    for (const f of running) f.left -= step;
    for (let i = running.length - 1; i >= 0; i--) if (running[i].left < 1e-9) running.splice(i, 1);
  }
  return { elapsed: t, spans };
}

/** The work of each file, such that the recorded durations come out again under contention `a`. */
function calibrate(files, a) {
  const { spans } = simulate(files);
  return files.map(([name]) => [
    name,
    spans.filter((s) => s.names.includes(name)).reduce((sum, s) => sum + (s.end - s.t) / (1 + a * (s.n - 1)), 0),
  ]);
}

/** The `a` at which the three files measured alone have, in total, their measured work. */
function fit(files) {
  const names = Object.keys(SINGLE);
  const measured = names.reduce((sum, n) => sum + SINGLE[n], 0);
  let [low, high] = [0, 2];
  for (let i = 0; i < 60; i++) {
    const a = (low + high) / 2;
    const work = calibrate(files, a).filter(([n]) => names.includes(n));
    if (work.reduce((sum, [, w]) => sum + w, 0) > measured) low = a;
    else high = a;
  }
  return low;
}

/** Consecutive tests in `k` parts whose largest sum is as small as it can be. */
function cut(tests, k) {
  if (k === 1) return [tests];
  let best;
  for (let i = 1; i <= tests.length - k + 1; i++) {
    const parts = [tests.slice(0, i), ...cut(tests.slice(i), k - 1)];
    const max = Math.max(...parts.map((p) => p.reduce((s, x) => s + x, 0)));
    if (!best || max < best.max) best = { max, parts };
  }
  return best.parts;
}

const testsByFile = (run) => {
  const found = new Map();
  for (const t of run.sf.tests)
    if (t.files.length === 1) found.set(t.files[0], [...(found.get(t.files[0]) ?? []), t.seconds]);
  return found;
};
const total = (xs) => xs.reduce((sum, x) => sum + x, 0);
const durations = (byFile, overhead = OVERHEAD) => [...byFile].map(([name, tests]) => [name, total(tests) + overhead]);

// Wall seconds of written waits that work orders 3 and 4 remove, from the inventory of step 4. Source values, not measured.
const WAITS = {
  "sf.test.ts": 4 * (5 - 1), // STOPPED_GRACE_MS 5 s to 1 s in four tests
  "proofs.test.ts": 2 * (10 - 2), // SF_COMMIT_LIMIT_MS 10 s to 2 s in the two hung-signing tests
  "merge.test.ts": 4 * 2, // `sleep 2` in two checks, two merges each
  "wake.test.ts": 2 * 2, // `sleep 2` in two stub scripts
};

/**
 * Elapsed seconds after each step in turn. A step changes the list of files; under contention `a` the work was
 * calibrated on the unchanged list, and a split shares a file's work in the proportion of its tests.
 */
function scenario(byFile, a, steps, slots = SLOTS, order = byName) {
  const work = new Map(calibrate(durations(byFile), a));
  // [name, work, test durations]
  let files = [...byFile].map(([name, tests]) => [name, work.get(name), tests]);
  const full = 1 + a * (SLOTS - 1);
  const results = [];
  for (const [label, step] of steps) {
    files = step(files, full);
    const run = simulate(files.map(([n, w]) => [n, w]), slots, a, order);
    // The files still running at the end.
    results.push([label, run.elapsed, run.spans.at(-1).names.join(", ")]);
  }
  return results;
}

const split = (parts) => (files, full) =>
  files.flatMap(([name, work, tests]) => {
    const k = parts[name];
    if (!k) return [[name, work, tests]];
    return cut(tests, k).map((part, i) => [
      `${name}#${i + 1}`,
      // Each new file pays the overhead again.
      (work * total(part)) / total(tests) + (i ? OVERHEAD / full : 0),
      part,
    ]);
  });
/** Takes wall seconds, as at full load, off the file; a split file gives an equal share from each part. */
const less = (seconds) => (files, full) => {
  const out = files.map((f) => [...f]);
  for (const [name, s] of Object.entries(seconds)) {
    const parts = out.filter(([n]) => n === name || n.startsWith(`${name}#`));
    for (const part of parts) part[1] -= s / parts.length / full;
  }
  return out;
};

function printModel() {
  console.log("### Calibration on every run: fixed durations, 11 slots\n");
  table(
    ["commit", "recorded s", "modelled s", "error s", "longest file", "its summed s", "all summed s / 11"],
    runs.map((r) => {
      const byFile = testsByFile(r);
      const [name, d] = durations(byFile, 0).sort((x, y) => y[1] - x[1])[0];
      const modelled = simulate(durations(byFile)).elapsed;
      return [r.commit, s(r.elapsed), s(modelled), s(modelled - r.elapsed), name, s(d), s(r.summed / SLOTS)];
    }),
  );

  for (const commit of values.commit ?? ["b68146f", runs.at(-1).commit]) {
    const run = runs.find((r) => r.commit === commit);
    if (!run) throw new Error(`no run of ${commit}`);
    const byFile = testsByFile(run);
    const a = fit(durations(byFile));
    console.log(`## Model of ${commit}: recorded ${s(run.elapsed)} s, ${byFile.size} files\n`);
    console.log(`Fitted a = ${a.toFixed(4)}: a file takes ${(1 + a * 10).toFixed(2)} times as long among 11 as alone.\n`);
    const work = new Map(calibrate(durations(byFile), a));
    table(
      ["file", "recorded sum s", "fitted alone s", "measured alone s"],
      Object.keys(SINGLE).map((n) => [n, s(total(byFile.get(n))), s(work.get(n)), s(SINGLE[n])]),
    );

    const same = (files) => files;
    console.log("### Sensitivity to the overhead per file (fixed durations)\n");
    table(["overhead s", "modelled s"], [0, 0.7, 2].map((o) => [o, s(simulate(durations(byFile, o)).elapsed)]));

    console.log("### Concurrency, files unchanged\n");
    table(
      ["slots", "A: fixed durations s", "B: contention s"],
      [3, 6, 8, 11, 16].map((c) => [c, s(simulate(durations(byFile), c).elapsed), s(scenario(byFile, a, [["", same]], c)[0][1])]),
    );

    // Steps in the order of the work orders; each is applied to the result of the ones before.
    const steps = [
      ["baseline", same],
      ["1 split merge.test.ts in 3", split({ "merge.test.ts": 3 })],
      ["2 remove fixed waits", less(WAITS)],
      // 0.13 s is one bare CLI start. That each test can lose one is an assumption.
      ["3 one CLI start fewer in each test", (files, full) => files.map(([n, w, t]) => [n, w - (0.13 * t.length) / full, t])],
      // 0.13 s of `pi --version` in each process that imports fake.ts; 16 files at step 3.
      ["4 one `pi --version` fewer in 16 files", (files, full) => files.map(([n, w, t], i) => [n, w - (i < 16 ? 0.13 / full : 0), t])],
      [
        "5 split the next long files in 2",
        split(Object.fromEntries([...byFile].filter(([n, t]) => n !== "merge.test.ts" && total(t) > 80).map(([n]) => [n, 2]))),
      ],
    ];
    const A = scenario(byFile, 0, steps);
    const B = scenario(byFile, a, steps);
    console.log("### Steps applied in turn, 11 slots\n");
    table(
      ["step", "A: s", "A: saved s", "B: s", "B: saved s", "A: last to end"],
      steps.map(([label], i) => [label, s(A[i][1]), i ? s(A[i - 1][1] - A[i][1]) : "", s(B[i][1]), i ? s(B[i - 1][1] - B[i][1]) : "", A[i][2]]),
    );
    console.log(`Files split by step 5: ${[...byFile].filter(([n, t]) => n !== "merge.test.ts" && total(t) > 80).map(([n]) => n).join(", ")}\n`);
    console.log("### Ranked plan: name order until merge.test.ts is split, then the longest files first\n");
    const lA = scenario(byFile, 0, steps, SLOTS, longestFirst);
    const lB = scenario(byFile, a, steps, SLOTS, longestFirst);
    const [split1, ...later] = steps.slice(1);
    const plan = [
      ["baseline", A[0][1], B[0][1]],
      [split1[0], A[1][1], B[1][1]],
      ["then start the longest files first", lA[1][1], lB[1][1]],
      ...later.map(([label], i) => [label, lA[i + 2][1], lB[i + 2][1]]),
    ];
    table(
      ["after step", "A: s", "A: saved s", "B: s", "B: saved s"],
      plan.map(([label, x, y], i) => [label, s(x), i ? s(plan[i - 1][1] - x) : "", s(y), i ? s(plan[i - 1][2] - y) : ""]),
    );
    console.log("### Each step alone, 11 slots\n");
    table(
      ["step", "A: saved s", "B: saved s"],
      steps.slice(1).map((step) => [
        step[0],
        s(A[0][1] - scenario(byFile, 0, [step])[0][1]),
        s(B[0][1] - scenario(byFile, a, [step])[0][1]),
      ]),
    );
    console.log("### Parts of a split merge.test.ts\n");
    table(
      ["parts", "tests in each", "summed s in each", "A: s", "B: s"],
      [2, 3, 4].map((k) => {
        const parts = cut(byFile.get("merge.test.ts"), k);
        const one = [["", split({ "merge.test.ts": k })]];
        return [k, parts.map((p) => p.length).join(", "), parts.map((p) => s(total(p))).join(", "), s(scenario(byFile, 0, one)[0][1]), s(scenario(byFile, a, one)[0][1])];
      }),
    );
    console.log("### Slots after all steps\n");
    table(
      ["slots", "A: s", "B: s"],
      [3, 8, 11, 16].map((c) => [c, s(scenario(byFile, 0, steps, c).at(-1)[1]), s(scenario(byFile, a, steps, c).at(-1)[1])]),
    );
  }
}

if (values.model) {
  printModel();
  process.exit(0);
}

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
const overRuns = (f) => runs.reduce((sum, r) => sum + f(r), 0);
console.log(
  `All runs: recorded ${overRuns((r) => r.sf.counts.tests)}, rows ${overRuns((r) => r.sf.tests.length)} = mapped ${overRuns((r) => r.mapped)} + ambiguous ${overRuns((r) => r.ambiguous.length)} + unmapped ${overRuns((r) => r.unmapped.length)}\n`,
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
