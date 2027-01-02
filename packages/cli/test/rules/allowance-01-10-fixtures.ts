// For the rules allowance-01 to allowance-10: a store of the allowance of its own, a provider that answers in this
// process, and a project whose workers are on Claude.
import { newPid, project } from "./project.ts";
// For its stand-in for hc, which a direct start asks for its terminals.
import "./retries-01-12-fixtures.ts";
import { root } from "./no-process.ts";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { promisify } from "node:util";
import type { AccountAllowance, AllowanceHold, AllowanceWindow, UserConfig } from "@churn/contracts";
import { evaluateAllowance, readAllowance, recordHold, refreshAllowance } from "../../src/allowance.ts";
import { addTask, claimAttempt, claimTask, type StartAllowance } from "../../src/db.ts";
import foreman, { type ForemanContext } from "../../src/foreman.ts";
import { loadFactory, start } from "../../src/start.ts";
import { eligibleStarts, startAllowances } from "../../src/worker-allowance.ts";

export const NOW = new Date("2026-12-26T12:00:00.000Z");
export const MS = 1 / 60_000;
/** The time that is so many minutes after NOW. */
export const at = (minutes: number) => new Date(NOW.getTime() + Math.round(minutes * 60_000)).toISOString();

type Window = AllowanceWindow["window"];
export const row = (window: Window, usedPercent: number, model: string | null = null, resetsAt: string | null = at(600)) =>
  ({ window, model, usedPercent, resetsAt });
export const session = (percent: number, resetsAt?: string | null) => row("session", percent, null, resetsAt);
export const weekly = (percent: number, resetsAt?: string | null) => row("weekly_all", percent, null, resetsAt);
export const held = (window: Window, since: number, until: number | null, model: string | null = null): AllowanceHold =>
  ({ window, model, since: at(since), until: until === null ? null : at(until) });

export const THRESHOLDS = { slowPercent: 80, holdPercent: 95 };
/** An entry whose last probe, at `readAt`, read the windows. */
export const entry = (windows: AllowanceWindow[], { readAt = 0, holds = [] as AllowanceHold[] } = {}): AccountAllowance =>
  ({ probe: { startedAt: at(readAt), endedAt: at(readAt) }, reading: { readAt: at(readAt), windows }, holds });
export const evaluate = (value: AccountAllowance | undefined, { model = "sonnet", thresholds = THRESHOLDS, minutes = 0 } = {}) =>
  evaluateAllowance(value, thresholds, model, new Date(at(minutes)));

/** The provider as `claude` reports it, and the commands that ran: the one that prints the secret, and `claude`. */
export const provider = { windows: [] as AllowanceWindow[], ran: [] as string[] };
export const SECRET = "s3cret";

function report(): string {
  const limits = provider.windows.map(({ window, model, usedPercent, resetsAt }) =>
    ({ kind: window, percent: usedPercent, resets_at: resetsAt, scope: model && { model: { display_name: model } } }));
  return [{ type: "assistant", usage_report: { rate_limits: { limits } } }, { type: "result", is_error: false }]
    .map((event) => `${JSON.stringify(event)}\n`).join("");
}

// Over the stand-ins that were imported, which still refuse everything else.
const others = { ...childProcess } as Record<"execFile" | "execFileSync", (...args: any[]) => any>;
const execFile = Object.assign((...args: any[]) => others.execFile(...args), {
  [promisify.custom](file: string, ...rest: any[]) {
    if (file !== "claude") return promisify(others.execFile)(file, ...rest);
    provider.ran.push(file);
    return Object.assign(Promise.resolve({ stdout: report() }), { child: {} });
  },
});
Object.assign(childProcess, {
  execFile,
  execFileSync(file: string, ...rest: unknown[]) {
    if (file !== "print-secret") return others.execFileSync(file, ...rest);
    provider.ran.push(file);
    return `${SECRET}\n`;
  },
});
syncBuiltinESMExports();

/** An empty state directory, and a repository where only the accounts `a` and `b` may run. */
export function store() {
  const dir = mkdtempSync(join(root, "allowance-"));
  const top = join(dir, "state");
  const repo = mkdtempSync(join(root, "repo-"));
  const account = { env: {}, secretEnv: { EXAMPLE_TOKEN: "token" } };
  const config: UserConfig = {
    factories: [],
    accounts: { a: account, b: account, c: account },
    trees: [{ path: repo, accounts: ["a", "b"] }],
    secrets: { token: { command: ["print-secret"] } },
    maxWorkers: 3,
    allowance: { claude: THRESHOLDS },
  };
  provider.ran.length = 0;
  let reads = 0;
  return {
    top, repo, config,
    file: join(top, "allowance.json"),
    text: () => readFileSync(join(top, "allowance.json"), "utf8"),
    files: () => (existsSync(top) ? readdirSync(top).sort() : undefined),
    reads: () => reads,
    entry: (name = "a") => readAllowance(top, name),
    hold: (hold: AllowanceHold, name = "a") => recordHold(top, name, hold),
    /** Refreshes the account at a time, with an answer of the provider or a function that gives it. */
    refresh(minutes: number, answer: AllowanceWindow[] | undefined | (() => Promise<AllowanceWindow[] | undefined>), name = "a") {
      return refreshAllowance(top, config, name, repo, {
        now: () => new Date(at(minutes)),
        read: async () => (reads++, typeof answer === "function" ? answer() : answer),
      });
    },
  };
}

const onClaude = (kind: string, model: string) => `---
description: A worker on Claude.
workerRole: ${kind}
harness:
  type: claude-code
  model: ${model}
---
Do what the brief says.
`;

/** A project whose planner is on Opus and whose implementer is on Sonnet, at a time that `clock` sets. */
export function onSubscription(t: TestContext, windows: AllowanceWindow[]) {
  t.mock.timers.enable({ apis: ["Date"], now: NOW.getTime() });
  const made = project(t);
  const { db, repo, paths, all, order } = made;
  const factory = join(repo, ".factory");
  writeFileSync(join(factory, "workers/planner/worker.md"), onClaude("spec", "opus"));
  writeFileSync(join(factory, "workers/implementer/worker.md"), onClaude("custom", "sonnet"));
  const yaml = readFileSync(join(factory, "factory.yaml"), "utf8");
  writeFileSync(join(factory, "factory.yaml"), yaml.replace("    attempts: 2\n", "    attempts: 2\n    workers: 3\n"));
  Object.assign(provider, { windows, ran: [] });

  const minutes = { planner: 1, implementer: 1 };
  const verdicts = async (): Promise<Record<string, StartAllowance>> =>
    startAllowances(await loadFactory(repo), repo, paths.top, Object.keys(minutes));
  const claims = { repo, title: "T", goal: "g", definitionHash: "h", checks: [], minutes: 1, lastRunDir: 0, runDir: paths.attempt };
  return {
    ...made, verdicts,
    clock: (minutes: number) => t.mock.timers.setTime(Date.parse(at(minutes))),
    /** An order with a waiting task of the role. */
    waiting(slug: string, role: string) {
      const { orderId, eventId } = order(slug);
      addTask(db, orderId, { role, brief: "b", checks: [] });
      return { orderId, eventId };
    },
    /** Asks to start the order's task, or with `fromQueue` its queued start, with the verdicts of now. */
    claim: async (orderId: string, eventId: string, fromQueue = false) =>
      claimTask(db, {
        orderId, n: 1, eventId, starterPid: newPid(), attempts: 2, workers: 3, minutes, lastRunDir: () => 0,
        runDir: paths.attempt, fromQueue, allowance: await verdicts(),
      }),
    /** Asks to start the order's task with the foreman's own tool, and gives the tool's answer. */
    async foremanStarts(slug: string, { orderId, eventId }: { orderId: string; eventId: string }) {
      const context: ForemanContext = {
        state: paths.root, order: orderId, slug, event: eventId, wakePid: process.pid, repo: "/repo", run: "run", attempts: 2, workers: 3, merge: false,
        roles: { planner: { minutes: 1, checks: [] }, implementer: { minutes: 1, checks: [] } }, allowance: await verdicts(),
      };
      const tools = new Map<string, Parameters<Parameters<typeof foreman>[0]["registerTool"]>[0]>();
      process.env.CHURN_FOREMAN = JSON.stringify(context);
      try {
        foreman({ registerTool: (tool) => void tools.set(tool.name, tool), on: () => {} });
      } finally {
        delete process.env.CHURN_FOREMAN;
      }
      return (await tools.get("start_attempt")!.execute("call", { task: 1 })).content[0]!.text;
    },
    /** `churn start` of the role. */
    async churnStart(slug: string, role: string) {
      const brief = join(made.dir, "brief.md");
      writeFileSync(brief, "Do it.\n");
      await start({ repo, order: slug, role, brief });
    },
    /** The claim of `churn start`, without the launch that follows it. */
    async claimDirect(slug: string, role: string) {
      const claimed = claimAttempt(db, { ...claims, factory: "t", slug, role, allowance: (await verdicts())[role]! });
      assert.ok("attemptId" in claimed);
      return claimed.attemptId;
    },
    /** Every row that a start could leave. */
    records: () =>
      Object.fromEntries(["orders", "tasks", "attempts", "events", "queued_starts"].map((table) => [table, all(`SELECT * FROM ${table}`)])),
    queue: () => all("SELECT order_id, n, event_id, allowance_key FROM queued_starts ORDER BY rowid"),
    taskStates: (orderId: string) => all("SELECT state FROM tasks WHERE order_id = ?", orderId).map(({ state }) => state),
    /** The orders whose queued starts may be woken now. */
    eligible: async () => (await eligibleStarts(db, paths)).map(({ orderId }) => orderId),
  };
}
