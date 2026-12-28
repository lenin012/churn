import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { readClaudeUsage } from "@churn/agents";
import type {
  AccountAllowance,
  AllowanceFile,
  AllowanceHold,
  AllowanceReading,
  AllowanceVerdict,
  AllowanceWindow,
  UserConfig,
} from "@churn/contracts";
import { checkAccount } from "@churn/definition";
import { lock } from "./db.ts";

const FRESH_MS = 5 * 60_000;
/** The provider is asked at most this often. */
const PROBE_MS = 60_000;
/** Longer than a probe takes: the reader limits the secrets to 10 s and the CLI to 20 s. */
const WAIT_MS = 35_000;
const POLL_MS = 100;

/** The account's entry in `<top>/allowance.json`, which all projects share. */
export function readAllowance(top: string, account: string): AccountAllowance | undefined {
  const { claude } = load(top);
  return Object.hasOwn(claude, account) ? claude[account] : undefined;
}

/** Adds the hold of one window and model, or extends the one it has: it never ends sooner or clears more easily. */
export function recordHold(top: string, account: string, hold: AllowanceHold): void {
  const next = projectHold(hold);
  if (!next) throw new Error("not an allowance hold");
  update(top, account, (entry) => {
    const old = entry.holds.find((other) => key(other) === key(next));
    const merged = old ? { ...next, since: later(old.since, next.since)!, until: later(old.until, next.until) } : next;
    return { ...entry, holds: [...entry.holds.filter((other) => other !== old), merged] };
  });
}

/**
 * The account's entry after asking the provider, if that is needed and the last probe started long enough ago. While
 * another caller's probe runs, it waits for that one's result. Throws when the account may not run in `repo`.
 */
export async function refreshAllowance(
  top: string,
  config: UserConfig,
  account: string,
  repo: string,
  {
    now = () => new Date(),
    read = readClaudeUsage,
  }: {
    now?: () => Date;
    read?: (config: UserConfig, account: string, repo: string) => Promise<AllowanceWindow[] | undefined>;
  } = {},
): Promise<AccountAllowance> {
  const problem = checkAccount(config, account, repo);
  if (problem) throw new Error(problem.message);
  if (config.side === "work") return { holds: [] };

  const deadline = performance.now() + WAIT_MS;
  let startedAt: string | undefined;
  while (!startedAt) {
    const entry = update(top, account, (entry) => {
      const at = now();
      const early = entry.probe && at.getTime() - Date.parse(entry.probe.startedAt) < PROBE_MS;
      if (early || !needsProbe(entry, at.getTime())) return entry;
      startedAt = at.toISOString();
      return { ...entry, probe: { startedAt, endedAt: null } };
    });
    if (startedAt) break;
    if (entry.probe?.endedAt !== null || performance.now() >= deadline) return entry;
    await sleep(POLL_MS);
  }

  const readAt = startedAt;
  // The cause of a failure is dropped, because it may hold a secret.
  const windows = await read(config, account, repo).catch(() => undefined);
  return update(top, account, (entry) => {
    // A later caller took over this claim.
    if (entry.probe?.startedAt !== readAt || entry.probe.endedAt !== null) return entry;
    const at = now();
    const ended = { ...entry, probe: { startedAt: readAt, endedAt: at.toISOString() } };
    const reading = windows && projectReading({ readAt, windows });
    if (!reading || at.getTime() - Date.parse(readAt) > FRESH_MS) return ended;
    return applyReading(ended, reading, config.allowance.claude.holdPercent);
  });
}

/** Whether the entry's reading no longer answers for the windows and holds it has. */
function needsProbe(entry: AccountAllowance, at: number): boolean {
  const reading = usableReading(entry, at);
  if (!reading) return true;
  const readAt = Date.parse(reading.readAt);
  return (
    reading.windows.some((row) => passed(row.resetsAt, at)) ||
    entry.holds.some((hold) => (hold.until === null || passed(hold.until, at)) && !follows(readAt, hold))
  );
}

/** The reading, if it is fresh. A newer probe that failed or still runs makes the last good reading stale. */
function usableReading({ reading, probe }: AccountAllowance, at: number): AllowanceReading | undefined {
  const age = reading ? at - Date.parse(reading.readAt) : NaN;
  return age >= 0 && age <= FRESH_MS && reading!.readAt === probe?.startedAt ? reading : undefined;
}

/** Whether a reading taken at `readAt` is late enough to end the hold. */
function follows(readAt: number, { since, until }: AllowanceHold): boolean {
  return readAt > Date.parse(since) && (until === null || readAt > Date.parse(until));
}

/** What the allowance lets a worker of `model` do at `now` (ADR 0059). */
export function evaluateAllowance(
  entry: AccountAllowance | undefined,
  { slowPercent, holdPercent }: UserConfig["allowance"]["claude"],
  model: string,
  now: Date,
): AllowanceVerdict {
  const reading = entry && usableReading(entry, now.getTime());
  const rows = reading ? reading.windows.filter((row) => applies(row.model, model)) : [];
  const known = rows.filter((row) => !passed(row.resetsAt, now.getTime()));
  const ending = (percent: number) =>
    known.filter((row) => row.usedPercent >= percent).map((row) => ({ window: row.window, model: row.model, until: row.resetsAt }));

  const holds = [...(entry?.holds ?? []).filter((hold) => applies(hold.model, model)), ...ending(holdPercent)];
  if (holds.length) return verdict("hold", holds);
  const slows = ending(slowPercent);
  if (slows.length) return verdict("slow", slows);
  // The provider's report has no session window for some accounts, so only the weekly one is required.
  const whole = known.some((row) => row.window === "weekly_all");
  return { level: whole && known.length === rows.length ? "open" : "slow" };
}

/**
 * The entry with the current probe's reading and the holds it adds and ends. A reading of any other probe
 * changes nothing. The caller applies a reading only while it is fresh.
 */
export function applyReading(entry: AccountAllowance, reading: AllowanceReading, holdPercent: number): AccountAllowance {
  if (reading.readAt !== entry.probe?.startedAt) return entry;
  const readAt = Date.parse(reading.readAt);
  const holds = new Map(entry.holds.map((hold) => [key(hold), hold]));
  for (const row of reading.windows) {
    if (passed(row.resetsAt, readAt)) continue;
    const hold = holds.get(key(row));
    if (row.usedPercent >= holdPercent) {
      holds.set(key(row), {
        window: row.window,
        model: row.model,
        since: hold?.since ?? reading.readAt,
        // A row without a reset must not drop the one that is known, or the hold could end before it.
        until: hold ? (row.resetsAt === null ? hold.until : later(hold.until, row.resetsAt)) : row.resetsAt,
      });
    } else if (hold && follows(readAt, hold)) {
      holds.delete(key(row));
    }
  }
  return { ...entry, reading, holds: [...holds.values()] };
}

/** Changes one account's entry under the file's lock. An unchanged entry is not written. */
function update(top: string, account: string, change: (entry: AccountAllowance) => AccountAllowance): AccountAllowance {
  const release = lock(join(top, "allowance.lock"), 5_000);
  try {
    const file = load(top);
    const entry = Object.hasOwn(file.claude, account) ? file.claude[account]! : { holds: [] };
    const next = change(entry);
    if (next !== entry) save(top, { ...file, claude: { ...file.claude, [account]: next } });
    return next;
  } finally {
    release();
  }
}

/** A missing or unparsable file is empty. */
function load(top: string): AllowanceFile {
  let text;
  try {
    text = readFileSync(join(top, "allowance.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { version: 1, claude: {} };
  }
  try {
    return project(JSON.parse(text));
  } catch {
    return { version: 1, claude: {} };
  }
}

function save(top: string, file: AllowanceFile): void {
  const temporary = join(top, `allowance.json.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, `${JSON.stringify(project(file))}\n`, { mode: 0o600, flag: "wx" });
    renameSync(temporary, join(top, "allowance.json"));
  } finally {
    rmSync(temporary, { force: true });
  }
}

// What follows keeps only the known fields of valid values, so that nothing else is ever stored or passed on.

function project(value: any): AllowanceFile {
  if (value?.version !== 1) return { version: 1, claude: {} };
  const entries = Object.entries<any>(value.claude ?? {}).map(([account, entry]) => [account, projectEntry(entry)]);
  return { version: 1, claude: Object.fromEntries(entries) };
}

function projectEntry(value: any): AccountAllowance {
  const startedAt = time(value?.probe?.startedAt);
  const endedAt = value?.probe?.endedAt === null ? null : time(value?.probe?.endedAt);
  const reading = projectReading(value?.reading);
  return {
    ...(startedAt && endedAt !== undefined && { probe: { startedAt, endedAt } }),
    ...(reading && { reading }),
    holds: (Array.isArray(value?.holds) ? value.holds : []).flatMap((hold: unknown) => projectHold(hold) ?? []),
  };
}

/** One bad row spoils the reading, because a reading without it could look open. */
function projectReading(value: any): AllowanceReading | undefined {
  const readAt = time(value?.readAt);
  if (!readAt || !Array.isArray(value.windows)) return undefined;
  const windows: AllowanceWindow[] = [];
  for (const row of value.windows) {
    const scope = projectScope(row);
    const resetsAt = row?.resetsAt === null ? null : time(row?.resetsAt);
    if (!scope || resetsAt === undefined || !Number.isFinite(row.usedPercent) || row.usedPercent < 0) return undefined;
    windows.push({ ...scope, usedPercent: row.usedPercent, resetsAt });
  }
  return { readAt, windows };
}

function projectHold(value: any): AllowanceHold | undefined {
  const scope = projectScope(value);
  const since = time(value?.since);
  const until = value?.until === null ? null : time(value?.until);
  return scope && since && until !== undefined ? { ...scope, since, until } : undefined;
}

function projectScope(value: any): Pick<AllowanceWindow, "window" | "model"> | undefined {
  const { window, model } = value ?? {};
  if (window !== "session" && window !== "weekly_all" && window !== "weekly_scoped") return undefined;
  if (model !== null && !(typeof model === "string" && /^[A-Za-z0-9 .-]{1,40}$/.test(model))) return undefined;
  return { window, model };
}

function time(value: unknown): string | undefined {
  const at = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? new Date(at).toISOString() : undefined;
}

/** A one-model window applies to the models that name its family, the first word of its label. */
function applies(label: string | null, model: string): boolean {
  return label === null || model.toLowerCase().includes(label.split(" ")[0]!.toLowerCase());
}

function passed(reset: string | null, at: number): boolean {
  return reset !== null && Date.parse(reset) <= at;
}

/** The later of two resets; an unknown one is the latest. */
function later(a: string | null, b: string | null): string | null {
  if (a === null || b === null) return null;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

function key({ window, model }: Pick<AllowanceWindow, "window" | "model">): string {
  return `${window}/${model}`;
}

/** The verdict of the window that ends last. */
function verdict(level: "slow" | "hold", ends: Pick<AllowanceHold, "window" | "model" | "until">[]): AllowanceVerdict {
  const { window, model, until } = ends.reduce((last, end) => (later(last.until, end.until) === last.until ? last : end));
  return { level, window, model, until };
}
