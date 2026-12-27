import type {
  AccountAllowance,
  AllowanceHold,
  AllowanceReading,
  AllowanceVerdict,
  AllowanceWindow,
  UserConfig,
} from "@sf/contracts";

const FRESH_MS = 5 * 60_000;

/** What the allowance lets a worker of `model` do at `now` (ADR 0059). */
export function evaluateAllowance(
  entry: AccountAllowance | undefined,
  { slowPercent, holdPercent }: UserConfig["allowance"]["claude"],
  model: string,
  now: Date,
): AllowanceVerdict {
  const reading = entry?.reading;
  const age = reading ? now.getTime() - Date.parse(reading.readAt) : NaN;
  // A newer probe that failed or still runs makes the last good reading stale.
  const usable = age >= 0 && age <= FRESH_MS && reading!.readAt === entry!.probe?.startedAt;
  const rows = usable ? reading!.windows.filter((row) => applies(row.model, model)) : [];
  const known = rows.filter((row) => !passed(row.resetsAt, now.getTime()));
  const ending = (percent: number) =>
    known.filter((row) => row.usedPercent >= percent).map((row) => ({ window: row.window, model: row.model, until: row.resetsAt }));

  const holds = [...(entry?.holds ?? []).filter((hold) => applies(hold.model, model)), ...ending(holdPercent)];
  if (holds.length) return verdict("hold", holds);
  const slows = ending(slowPercent);
  if (slows.length) return verdict("slow", slows);
  const whole = (["session", "weekly_all"] as const).every((window) => known.some((row) => row.window === window));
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
        until: hold ? later(hold.until, row.resetsAt) : row.resetsAt,
      });
    } else if (hold && readAt > Date.parse(hold.since) && (hold.until === null || readAt > Date.parse(hold.until))) {
      holds.delete(key(row));
    }
  }
  return { ...entry, reading, holds: [...holds.values()] };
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
