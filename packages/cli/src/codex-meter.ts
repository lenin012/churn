// The allowance readings of recorded Codex sessions, in `<top>/codex-meter.json`, which all projects share (ADR 0121).
// They come only from session files: no login is read, and the provider is not asked.
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mergeCodexWindows, readCodexWindows } from "@churn/agents";
import type { CodexMeterFile, CodexWindow } from "@churn/contracts";
import { lock } from "./db.ts";
import type { AttemptRecord } from "./start.ts";

/** New Codex workers are held from this share used. The meter is shared, so the rest is pi's (ADR 0118). */
const HOLD_PERCENT = 95;
export const CODEX_FRESH_MINUTES = 60;
const FRESH_MS = CODEX_FRESH_MINUTES * 60_000;

export type CodexVerdict =
  | { level: "open" | "slow" }
  | { level: "hold"; windowMinutes: number; until: string };

const ahead = (row: CodexWindow, now: Date) => Date.parse(row.resetsAt) > now.getTime();

const fresh = (row: CodexWindow, now: Date) => {
  const age = now.getTime() - Date.parse(row.observedAt);
  return age >= 0 && age <= FRESH_MS;
};

/** The reading that holds new Codex workers at `now`, if one does: of those that would, the one that resets last. */
export function codexHold(windows: CodexWindow[] | undefined, now: Date): CodexWindow | undefined {
  return (windows ?? [])
    .filter((row) => ahead(row, now) && row.usedPercent >= HOLD_PERCENT)
    .sort((a, b) => Date.parse(b.resetsAt) - Date.parse(a.resetsAt))[0];
}

/** The share used, or `null` once the reading is stale or its window has reset. */
export const freshPercent = (row: CodexWindow, now: Date): number | null =>
  ahead(row, now) && fresh(row, now) ? row.usedPercent : null;

/** What the recorded readings let a new Codex worker do at `now` (ADR 0121). A hold is named by its latest reset. */
export function evaluateCodexMeter(windows: CodexWindow[] | undefined, now: Date): CodexVerdict {
  const held = codexHold(windows, now);
  if (held) return { level: "hold", windowMinutes: held.windowMinutes, until: held.resetsAt };
  const complete = windows?.some((row) => row.window === "primary") &&
    windows.every((row) => ahead(row, now) && fresh(row, now));
  return { level: complete ? "open" : "slow" };
}

/** The account's readings, or nothing if there are none that can be read. */
export function codexMeter(top: string, account: string): CodexWindow[] | undefined {
  try {
    const { codex } = load(top);
    return Object.hasOwn(codex, account) ? codex[account] : undefined;
  } catch {
    return undefined;
  }
}

/** Keeps what the session of a Codex attempt recorded. It never fails the caller, who still has to settle. */
export async function keepCodexMeter(top: string, record: AttemptRecord): Promise<void> {
  if (record.harness !== "codex" || !record.transcriptPath) return;
  try {
    const read = await readCodexWindows(record.transcriptPath);
    if (!read) return;
    const release = lock(join(top, "codex-meter.lock"), 5_000);
    try {
      const file = load(top);
      const old = Object.hasOwn(file.codex, record.account) ? file.codex[record.account]! : [];
      // One from the future would outlast every true reading.
      const past = (rows: CodexWindow[]) => rows.filter((row) => Date.parse(row.observedAt) <= Date.now());
      const windows = mergeCodexWindows(past(old), past(read));
      if (windows.length) save(top, { version: 1, codex: { ...file.codex, [record.account]: windows } });
    } finally {
      release();
    }
  } catch (error) {
    console.error((error as Error).message);
  }
}

/** A missing or unparsable file is empty. Only known fields of valid values are kept. */
function load(top: string): CodexMeterFile {
  let text;
  try {
    text = readFileSync(join(top, "codex-meter.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { version: 1, codex: {} };
  }
  try {
    const value = JSON.parse(text);
    if (value?.version !== 1) return { version: 1, codex: {} };
    const accounts = Object.entries<unknown>(value.codex ?? {}).map(([account, rows]) =>
      [account, Array.isArray(rows) ? rows.flatMap((row) => project(row) ?? []) : []] as const);
    return { version: 1, codex: Object.fromEntries(accounts) };
  } catch {
    return { version: 1, codex: {} };
  }
}

function project(row: any): CodexWindow | undefined {
  const { window, usedPercent, windowMinutes } = row ?? {};
  const [resetsAt, observedAt] = [row?.resetsAt, row?.observedAt].map(time);
  if (window !== "primary" && window !== "secondary") return undefined;
  if (!(Number.isFinite(usedPercent) && usedPercent >= 0)) return undefined;
  if (!(Number.isFinite(windowMinutes) && windowMinutes > 0) || !resetsAt || !observedAt) return undefined;
  return { window, usedPercent, windowMinutes, resetsAt, observedAt };
}

function time(value: unknown): string | undefined {
  const at = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? new Date(at).toISOString() : undefined;
}

function save(top: string, file: CodexMeterFile): void {
  const temporary = join(top, `codex-meter.json.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, `${JSON.stringify(file)}\n`, { mode: 0o600, flag: "wx" });
    renameSync(temporary, join(top, "codex-meter.json"));
  } finally {
    rmSync(temporary, { force: true });
  }
}
