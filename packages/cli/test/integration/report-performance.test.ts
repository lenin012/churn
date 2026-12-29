// `churn report` on a project of about this repository's size. It measures, and asserts no wall-clock time.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { cpus, release, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { addPiRun, createOrder, openDb, transaction } from "../../src/db.ts";
import { countLandings } from "../../src/landing-history.ts";

const cli = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
const results = fileURLToPath(new URL("../../../../node_modules/.cache/", import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-report-performance-")));
after(() => rmSync(root, { recursive: true, force: true }));
const repo = join(root, "repo");
const database = join(root, "state/projects/churn/churn.sqlite");
/** No run directory is ever made. */
const runs = join(root, "runs");
const env = {
  PATH: process.env.PATH!, HOME: root, HC_SESSION: "churn-report-performance-test",
  CHURN_STATE_DIR: join(root, "state"), CHURN_CONFIG_DIR: join(root, "config"),
};

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();

const BASE_COMMITS = 1000;
const FILES = 400;
const TOKENS = { input: 1000, cacheRead: 100_000, cacheCreation: 10_000, output: 2000 };
/** The list price of `TOKENS` on `claude-sonnet-5-6`, with all cache creation at the 5-minute rate. */
const RUN_USD = 0.057;

type Kind = "standalone" | "one-order" | "sliced";
type Fate = "recent" | "earlier" | "open" | "cancelled";

/** What the report of the last 30 days must say, counted as the fixture is made. */
const expected = { landed: 0, changedLines: 0, runs: 0, settled: 0, firstPass: 0, unknownFirstPass: 0 };
const size = { groups: 0, orders: 0, attempts: 0, piRuns: 0, commits: BASE_COMMITS };

const stream: string[] = [];
const contents = new Map<string, string>();
let mark = 0;
const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;
const body = Array.from({ length: 10 }, () => "The change and why it was made, as a commit body says it.\n").join("");

/** Appends `lines` lines to one file, and returns the mark of the commit. */
function commit(file: string, lines: number, at: number, subject: string, trailer = ""): number {
  const content = (contents.get(file) ?? "") +
    Array.from({ length: lines }, (_, line) => `line ${mark} ${line}\n`).join("");
  contents.set(file, content);
  stream.push(`commit refs/heads/main\nmark :${++mark}\ncommitter t <t@example.invalid> ${Math.floor(at / 1000)} +0000\n` +
    `${data(`${subject}\n\n${body}${trailer}`)}M 100644 inline ${file}\n${data(content)}`);
  return mark;
}

interface Attempt { id: string; role: string; commit: number | null }
interface Order {
  slug: string;
  attempts: Attempt[];
  slice: boolean;
  /** The mark of its last commit, which is its merged commit. */
  head: number | null;
  lines: number;
}
interface Group { n: number; kind: Kind; fate: Fate; start: number; end: number; orders: Order[] }

const ROLES: Record<Kind, string[][]> = {
  standalone: [["implementer", "reviewer"]],
  "one-order": [["planner", "implementer", "implementer", "reviewer", "tester-fixer"]],
  // Three slices, and the order that lands the feature.
  sliced: [["implementer", "reviewer"], ["implementer", "reviewer"], ["implementer", "reviewer"], ["tester-fixer"]],
};

/** Every time is hours away from both edges of the window. */
function endOf(fate: Fate, index: number): number {
  if (fate === "recent") return now - 28 * DAY + index * 4 * HOUR;
  if (fate === "earlier") return now - 60 * DAY + index * 12 * HOUR;
  return now - 20 * DAY + index * 12 * HOUR;
}

function plan(): Group[] {
  const counts: [Fate, number][] = [["earlier", 50], ["recent", 150], ["open", 20], ["cancelled", 20]];
  return counts.flatMap(([fate, count]) => Array.from({ length: count }, (_, index) => ({ fate, index })))
    .map(({ fate, index }, n) => {
      const kind = (["standalone", "one-order", "sliced"] as const)[n % 3]!;
      const landed = fate === "recent" || fate === "earlier";
      const end = endOf(fate, index);
      const orders = ROLES[kind].map((roles, i): Order => {
        const slug = `g${n}-${i}`;
        const k = new Map<string, number>();
        let head: number | null = null;
        let lines = 0;
        const attempts = roles.map((role): Attempt => {
          k.set(role, (k.get(role) ?? 0) + 1);
          const id = `${slug}/${role}/${k.get(role)}`;
          // A tester-fixer commits only where it lands a sliced feature.
          if (!landed || !(role === "implementer" || (role === "tester-fixer" && kind === "sliced"))) {
            return { id, role, commit: null };
          }
          const added = 1 + (mark % 7);
          head = commit(`src/file-${mark % FILES}.ts`, added, end, `change ${slug}`,
            `\nWork order ${slug}, attempt ${id}.\n`);
          lines += added;
          size.commits++;
          return { id, role, commit: head };
        });
        return { slug, attempts, slice: kind === "sliced" && i < 3, head, lines };
      });
      return { n, kind, fate, start: end - 6 * HOUR, end, orders };
    });
}

function record(groups: Group[], sha: (mark: number) => string) {
  const db = openDb(database);
  const event = db.prepare("INSERT INTO outbox (name, data, at) VALUES (?, ?, ?)");
  const emit = (name: string, payload: object, at: number) => event.run(name, JSON.stringify(payload), iso(at));
  const task = db.prepare(
    `INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'b', 'passed', '[]', ?, ?)`,
  );
  const attempt = db.prepare(
    `INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at, ended_at,
       base_commit, head_commit, model, input_tokens, cache_read_tokens, cache_creation_tokens, output_tokens,
       cache_creation_5m_tokens, cache_creation_1h_tokens)
     VALUES (?, ?, ?, 1, ?, 'reported', 30, ?, ?, 'base', ?, 'claude-sonnet-5-6', ?, ?, ?, ?, ?, 0)`,
  );
  const request = db.prepare(
    `INSERT INTO requests (request_id, repo, text, state, runner_pid, created_at, updated_at)
     VALUES (?, ?, 't', 'handed_in', 1, ?, ?)`,
  );
  const piRun = (runId: string, end: number, of: { kind: "curator"; requestId: string } |
    { kind: "foreman"; orderId: string }) => {
    addPiRun(db, {
      ...of, runId, model: "claude-sonnet-5-6", tokens: TOKENS,
      cacheLifetimes: { fiveMinutes: TOKENS.cacheCreation, oneHour: 0 }, startedAt: iso(end - 60_000), endedAt: iso(end),
    });
    size.piRuns++;
  };

  transaction(db, () => {
    for (const { n, kind, fate, start, end, orders } of groups) {
      const inWindow = fate !== "earlier";
      const landed = fate === "recent" || fate === "earlier";
      size.groups++;
      if (fate === "recent") expected.landed++;
      if (fate === "recent" || fate === "cancelled") expected.settled++;
      for (const { slug, head } of orders) {
        const { orderId } = createOrder(db, {
          factory: "churn", repo, slug, title: `Order ${slug}`, goal: "g", direct: false, definitionHash: "",
        });
        size.orders++;
        db.prepare("UPDATE orders SET created_at = ?, updated_at = ?, state = ?, merged_commit = ? WHERE order_id = ?")
          .run(iso(start), iso(end), landed ? "merged" : fate, head === null ? null : sha(head), orderId);
        if (landed) emit("order.merged", { id: orderId }, end);
      }

      const last = `churn/${orders.at(-1)!.slug}`;
      if (kind !== "standalone") {
        const requestId = `request-${n}`;
        request.run(requestId, repo, iso(start - HOUR), iso(start));
        if (kind === "one-order") {
          db.prepare(
            "INSERT INTO one_order_features (order_id, request_id, reviewer, verifier) VALUES (?, ?, 'r', 'v')",
          ).run(last, requestId);
        } else {
          db.prepare(
            `INSERT INTO features (request_id, repo, title, target, brief, created_at, landing_order_id)
             VALUES (?, ?, ?, ?, '{}', ?, ?)`,
          ).run(requestId, repo, `Feature ${n}`, `churn-feature/${requestId}`, iso(start), last);
          for (const { slug, slice } of orders) {
            const link = db.prepare("INSERT INTO request_orders (order_id, request_id) VALUES (?, ?)");
            if (!slice) continue;
            db.prepare("INSERT INTO feature_slices (order_id, feature_id, slice_id) VALUES (?, ?, ?)")
              .run(`churn/${slug}`, requestId, slug);
            link.run(`churn/${slug}`, requestId);
          }
        }
        piRun(`curator-${n}`, start, { kind: "curator", requestId });
        if (inWindow) expected.runs++;
      }
      if (n % 4 === 0) {
        piRun(`foreman-${n}`, end - HOUR, { kind: "foreman", orderId: last });
        if (inWindow) expected.runs++;
      }

      let step = 0;
      for (const { slug, attempts } of orders) {
        const orderId = `churn/${slug}`;
        for (const [i, { id, role, commit: made }] of attempts.entries()) {
          const from = start + step++ * 20 * 60_000;
          const to = from + 10 * 60_000;
          task.run(`${orderId}#${i + 1}`, orderId, i + 1, role, iso(from), iso(to));
          attempt.run(id, orderId, `${orderId}#${i + 1}`, join(runs, id), iso(from), iso(to),
            made === null ? null : sha(made), TOKENS.input, TOKENS.cacheRead, TOKENS.cacheCreation, TOKENS.output,
            TOKENS.cacheCreation);
          emit("attempt.started", { id, orderId }, from);
          emit("attempt.ended", { id, orderId }, to);
          size.attempts++;
          if (inWindow) expected.runs++;
        }
      }

      if (!landed) continue;
      const lines = orders.reduce((sum, order) => sum + order.lines, 0);
      // Some of each result, and some unknown.
      const firstPass = n % 5 === 0 ? null : Number(n % 4 !== 1);
      db.prepare(
        `INSERT INTO default_landings (order_id, attempt_id, target, commit_sha, changed_lines, first_pass)
         VALUES (?, ?, 'main', ?, ?, ?)`,
      ).run(last, orders.at(-1)!.attempts.at(-1)!.id, sha(orders.at(-1)!.head!), lines, firstPass);
      if (fate !== "recent") continue;
      expected.changedLines += lines;
      expected.firstPass += firstPass ?? 0;
      if (firstPass === null) expected.unknownFirstPass++;
    }
  });
  db.close();
}

before(() => {
  for (let n = 0; n < BASE_COMMITS; n++) {
    commit(`src/file-${n % FILES}.ts`, 1, now - 90 * DAY + n * 60_000, `base ${n}`);
  }
  const groups = plan();
  mkdirSync(repo);
  execFileSync("git", ["-C", repo, "init", "-q", "-b", "main"]);
  const marks = join(root, "marks");
  execFileSync("git", ["-C", repo, "fast-import", "--quiet", `--export-marks=${marks}`],
    { input: stream.join(""), maxBuffer: Infinity });
  const shas = new Map(readFileSync(marks, "utf8").trim().split("\n")
    .map((line) => line.split(" ")).map(([of, sha]) => [Number(of!.slice(1)), sha!]));
  record(groups, (of) => shas.get(of)!);
});

/** The report of the last 30 days, and how long the command took. */
function report(extra: string[] = [], options: string[] = []) {
  const started = performance.now();
  const result = spawnSync(process.execPath, [...extra, cli, "report", "--days", "30", "--json", ...options],
    { cwd: repo, env, encoding: "utf8", maxBuffer: Infinity });
  const ms = performance.now() - started;
  assert.equal(result.status, 0, result.stderr);
  return { ms, found: JSON.parse(result.stdout) };
}

test("the report has the figures of the fixture, and writes nothing", () => {
  assert.ok(size.attempts >= 1000, `${size.attempts}`);
  const bytes = readFileSync(database);
  const { overall, usage } = report().found;
  assert.deepEqual([overall.output.landed, overall.output.changedLines], [expected.landed, expected.changedLines]);
  const known = expected.landed - expected.unknownFirstPass;
  assert.deepEqual(
    [overall.firstPassYield, overall.firstPassUnknownGroups, overall.restoredFirstPassGroups,
      overall.restoredChangedLinesGroups],
    [Math.round((expected.firstPass / known) * 10_000) / 10_000, expected.unknownFirstPass, 0, 0],
  );
  assert.equal(usage.window.runs, expected.runs);
  assert.ok(Math.abs(usage.window.listPriceUsd - expected.runs * RUN_USD) < 1e-6, `${usage.window.listPriceUsd}`);
  assert.equal(usage.settledOrders.orders.length, expected.settled);
  assert.deepEqual(readFileSync(database), bytes);
  // Neither a run directory nor a harness's transcripts.
  for (const path of [runs, join(root, ".claude"), join(root, ".pi")]) assert.equal(existsSync(path), false, path);
});

test("the lines of many landings together are those of a `git diff` for each", (t) => {
  const dir = join(root, "diffs");
  mkdirSync(dir);
  const before = { ...process.env };
  t.after(() => { process.env = before; });
  process.env = { ...before, HOME: root, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  const write = (file: string, content: string) => writeFileSync(join(dir, file), content);
  const save = (message: string) => {
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.invalid");
  // Repeated lines, so that the algorithms have a choice.
  const text = Array.from({ length: 30 }, (_, line) => `${line % 4 ? "}" : `part ${line}`}\n`).join("");
  write("a.txt", text);
  write("bin.dat", "\0one");
  let base = save("base");

  const found: { slug: string; base: string; head: string }[] = [];
  const land = (slug: string, ...changes: (() => void)[]) => {
    const head = changes.map((change, i) => {
      change();
      return save(`${slug}\n\nWork order ${slug}, attempt ${slug}/${i}.`);
    }).at(-1)!;
    found.push({ slug, base, head });
    // A commit of no work order ends the landing before the next one.
    base = save("between");
  };
  land("many", () => write("a.txt", `${text}more\n`), () => write("c.txt", "new\n"));
  land("rename", () => {
    git("mv", "a.txt", "b.txt");
    write("b.txt", `${text.replace("part 4\n", "}\nchanged\n")}more\n`);
  });
  land("binary", () => {
    write("bin.dat", "\0two");
    write("c.txt", "newer\n");
  });
  land("empty", () => {});

  // Oldest first, so that a later landing is not in the history that is already read.
  const wanted = [...found, found[1]!];
  const landings = wanted.map(({ slug, base, head }) => ({
    commit: head, slugs: new Set([slug]),
    attempts: [{ attemptId: `${slug}/0`, baseCommit: base, headCommit: head }] as Parameters<
      typeof countLandings
    >[1][number]["attempts"],
  }));
  const linesOf = (of: typeof landings) => countLandings(dir, of).map((counted) => counted?.lines ?? null);
  landings.splice(2, 0, { commit: "0".repeat(40), slugs: new Set(["gone"]), attempts: [] });
  const trace = join(root, "diffs.trace");
  for (const [renames, algorithm] of [[], ["false", "histogram"], ["copies", "patience"]]) {
    if (renames) git("config", "diff.renames", renames);
    if (algorithm) git("config", "diff.algorithm", algorithm);
    const separate: (number | null)[] = wanted.map(({ base, head }) =>
      git("diff", "--numstat", "--no-ext-diff", "--no-textconv", base, head, "--").split("\n")
        .flatMap((row) => row.split("\t").slice(0, 2)).reduce((sum, lines) => sum + (Number(lines) || 0), 0));
    separate.splice(2, 0, null);
    rmSync(trace, { force: true });
    process.env.GIT_TRACE = trace;
    const together = linesOf(landings);
    delete process.env.GIT_TRACE;
    assert.deepEqual(together, separate, `${renames} ${algorithm}`);
    const commands = readFileSync(trace, "utf8");
    assert.match(commands, /built-in: git diff-tree --stdin/);
    assert.doesNotMatch(commands, /built-in: git diff --numstat/);
    assert.equal(linesOf(landings.slice(0, 1))[0], separate[0]);
  }

  // A setting that no option of `diff-tree` reproduces leaves each diff to `git diff`.
  const last = linesOf(landings);
  git("config", "diff.ignoreSubmodules", "all");
  rmSync(trace, { force: true });
  process.env.GIT_TRACE = trace;
  assert.deepEqual(linesOf(landings), last);
  delete process.env.GIT_TRACE;
  assert.doesNotMatch(readFileSync(trace, "utf8"), /built-in: git diff-tree/);
});

interface Profile {
  nodes: { id: number; callFrame: { functionName: string }; children?: number[] }[];
  samples: number[];
  timeDeltas: number[];
}

/** The sampled time of the whole process, and of each named function with everything that it called. */
function inclusiveMs({ nodes, samples, timeDeltas }: Profile, names: string[]) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const parents = new Map(nodes.flatMap((node) => (node.children ?? []).map((child) => [child, node.id])));
  const times = Object.fromEntries(["total", ...names].map((name) => [name, 0]));
  samples.forEach((sample, i) => {
    const stack = new Set<string>(["total"]);
    for (let id: number | undefined = sample; id !== undefined; id = parents.get(id)) {
      stack.add(byId.get(id)!.callFrame.functionName);
    }
    for (const name of stack) if (Object.hasOwn(times, name)) times[name]! += timeDeltas[i]! / 1000;
  });
  return times;
}

// Only on request: under `--cpu-prof` the command sometimes never ends on a busy machine, and nothing here is asserted.
test("the time of the command, by phase", { skip: process.env.CHURN_REPORT_BENCHMARK !== "1" }, (t) => {
  const five = (options: string[] = []) => {
    const runs = Array.from({ length: 5 }, () => Math.round(report([], options).ms));
    return { runs, median: runs.toSorted((a, b) => a - b)[2] };
  };
  const wallMs = five();
  const previousWallMs = five(["--previous"]);
  const profiles = join(root, "profile");
  const profiled = report(["--cpu-prof", `--cpu-prof-dir=${profiles}`]);
  const [name] = readdirSync(profiles);
  const found = inclusiveMs(JSON.parse(readFileSync(join(profiles, name!), "utf8")),
    ["reportOf", "recordsIn", "reportRecords", "lifetimeRuns", "summarize"]);
  const of = (key: string) => found[key]!;
  const phases = Object.fromEntries(Object.entries({
    sqlite: of("reportRecords"),
    grouping: of("recordsIn") - of("reportRecords"),
    pricing: of("summarize"),
    otherInReportOf: of("reportOf") - of("recordsIn") - of("summarize"),
    startupAndConfiguration: of("total") - of("reportOf"),
  }).map(([phase, ms]) => [phase, Math.round(ms)]));
  const result = {
    machine: {
      cpu: cpus()[0]!.model, cpus: cpus().length, memoryGb: Math.round(totalmem() / 2 ** 30),
      platform: process.platform, release: release(),
    },
    node: process.version,
    git: execFileSync("git", ["version"], { encoding: "utf8" }).trim(),
    fixture: { ...size, files: contents.size, databaseBytes: statSync(database).size, ...expected },
    wallMs,
    previousWallMs,
    profile: {
      wallMs: Math.round(profiled.ms), sampledMs: Math.round(of("total")), phases,
      lifetimeRunsMs: Math.round(of("lifetimeRuns")),
    },
  };
  mkdirSync(results, { recursive: true });
  writeFileSync(join(results, "report-performance.json"), `${JSON.stringify(result, null, 2)}\n`);
  t.diagnostic(JSON.stringify(result));
});
