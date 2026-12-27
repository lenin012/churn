import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { AllowanceWindow, UserConfig } from "@churn/contracts";
import { checkAccount } from "@churn/definition";
import { launchEnvironment } from "./launch.ts";

const ARGS = [
  ["-p", "/usage"],
  ["--model", "haiku"],
  ["--output-format", "stream-json"],
  ["--verbose", "--safe-mode"],
  ["--setting-sources", ""],
  ["--strict-mcp-config"],
  ["--tools", ""],
  ["--no-session-persistence"],
].flat();

/**
 * The allowance of the account's Claude login, as `/usage` reports it without a model turn (ADR 0059).
 * Throws when the account may not run in `repo`. Undefined when there is no reading; the cause is
 * dropped, because it may hold a secret or the CLI's raw output.
 */
export async function readClaudeUsage(
  config: UserConfig,
  account: string,
  repo: string,
  inherited = process.env,
  limitMs = 20_000,
): Promise<AllowanceWindow[] | undefined> {
  const problem = checkAccount(config, account, repo);
  if (problem) throw new Error(problem.message);
  // A work account is on a gateway, with no login whose allowance could be read.
  if (config.side === "work") return undefined;
  try {
    const env = launchEnvironment(config, { account, secrets: [] }, inherited, { dir: repo, secretLimitMs: 10_000 });
    const run = promisify(execFile)("claude", ARGS, { cwd: repo, env, timeout: limitMs, killSignal: "SIGKILL", maxBuffer: 1024 * 1024 });
    run.child.stdin?.end();
    return windows((await run).stdout);
  } catch {
    return undefined;
  }
}

/** The report's known windows, with only the fields of `AllowanceWindow`. Throws when the output is not a whole report. */
function windows(stdout: string): AllowanceWindow[] | undefined {
  const events = stdout
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
  if (events.find((event) => event.type === "result")?.is_error !== false) return undefined;
  const limits = events.find((event) => event.type === "assistant" && event.usage_report)?.usage_report.rate_limits?.limits;
  if (!Array.isArray(limits)) return undefined;

  const rows = new Map<string, AllowanceWindow>();
  for (const limit of limits) {
    const window = limit.kind;
    if (window !== "session" && window !== "weekly_all" && window !== "weekly_scoped") continue;
    const model: unknown = window === "weekly_scoped" ? (limit.scope?.model?.display_name ?? null) : null;
    if (window === "weekly_scoped" && model === null) continue;
    if (model !== null && !(typeof model === "string" && /^[A-Za-z0-9 .-]{1,40}$/.test(model))) return undefined;
    const { percent, resets_at: reset } = limit;
    if (!Number.isFinite(percent) || percent < 0) return undefined;
    if (reset !== null && !(typeof reset === "string" && Number.isFinite(Date.parse(reset)))) return undefined;
    const key = `${window}/${model}`;
    if (rows.has(key)) return undefined;
    rows.set(key, { window, model, usedPercent: percent, resetsAt: reset === null ? null : new Date(reset).toISOString() });
  }
  return rows.size ? [...rows.values()] : undefined;
}
