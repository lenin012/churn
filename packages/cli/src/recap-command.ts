// `churn recap`: one project's recap for a window of time, as text or JSON (ADR 0154). It only reads.
import { configuredCard, type PriceCard } from "./list-price.ts";
import { canonical, quoted } from "./project-home.ts";
import { readRecap, type RecapSource } from "./recap-records.ts";
import { carriedOf, recapOf } from "./recap.ts";
import { type FeedbackEntry, feedbackIn, feedbackLine, inert, quote, undatedFeedback } from "./report-feedback.ts";
import { usdText } from "./run-usage.ts";
import { mainCheckout } from "./start.ts";

type Recap = ReturnType<typeof recapOf>;

export interface RecapOptions {
  repo?: string;
  since?: string;
  hours?: string;
  json?: boolean;
}

export interface RecapDeps {
  checkout?: (dir: string) => string;
  clock?: () => Date;
  card?: () => Promise<PriceCard>;
  reader?: (project: string) => Promise<RecapSource>;
  print?: (text: string) => void;
}

const HOUR = 3_600_000;
const SHOWN = 20;
const LONG = 200;
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/;

/** Whether a flag of the recap's window is given to another command. */
export const windowFlagsMisused = (command: string | undefined, values: { since?: unknown; hours?: unknown }) =>
  command !== "recap" && (values.since !== undefined || values.hours !== undefined);

/** A real date and time with its offset, in ms. `Date.parse` alone would take 30 February for 2 March. */
function timestamp(text: string): number {
  const found = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d)(?:\.\d+)?)?(?:Z|[+-](\d\d):(\d\d))$/.exec(text);
  if (found) {
    const [year, month, day, hour, minute, second = 0, offsetHour = 0, offsetMinute = 0] =
      found.slice(1).map((part) => (part === undefined ? undefined : Number(part))) as number[];
    // A day or month that does not exist rolls over into another one.
    const date = new Date(0);
    date.setUTCFullYear(year!, month! - 1, day!);
    if (date.getUTCMonth() === month! - 1 && date.getUTCDate() === day && hour! <= 23 && minute! <= 59 &&
        second <= 59 && offsetHour <= 23 && offsetMinute <= 59) {
      return Date.parse(text);
    }
  }
  throw new Error(`--since must be a date and time with a timezone, such as 2026-01-31T09:00:00Z, not "${text}"`);
}

function startOf({ since, hours }: RecapOptions, now: number): number {
  if (since !== undefined && hours !== undefined) throw new Error("--since and --hours cannot be used together");
  if (since !== undefined) {
    const from = timestamp(since);
    if (from > now) throw new Error(`--since must not be in the future, as "${since}" is`);
    return from;
  }
  const count = Number(hours ?? "24");
  const from = now - count * HOUR;
  if (hours !== undefined && (!/^\d+(\.\d+)?$/.test(hours) || !(count > 0) || Number.isNaN(new Date(from).getTime()))) {
    throw new Error(`--hours must be a number above 0, not "${hours}"`);
  }
  return from;
}

/** Text from the records, cut short and quoted, so that it cannot add a line or command the terminal. */
const shown = (text: string) => quote(text.length > LONG ? `${text.slice(0, LONG - 1)}…` : text);

/** As it is, so that it can be copied, unless it could add a line or command the terminal. */
const plain = (text: string) => (UNSAFE.test(text) ? quote(text) : text);

const usd = (value: number | null) => (value === null ? "not recorded" : usdText(value));

function duration(ms: number | null): string {
  if (ms === null) return "not recorded";
  return ms < HOUR ? `${Math.round(ms / 60_000)}m` : `${Math.round(ms / HOUR * 10) / 10}h`;
}

/** The notes of every role in the window (ADR 0158). */
function feedbackOf({ feedback, notes, gaps }: RecapSource, from: number, to: number) {
  const items = feedbackIn(feedback, notes, from, to);
  const undated = undatedFeedback(feedback, notes);
  return {
    count: items.length,
    items,
    gaps: [...gaps, ...(undated ? [`${undated} feedback entries have no readable time, so they are not listed.`] : [])],
  };
}

function textOf(
  recap: Recap, carried: ReturnType<typeof carriedOf>, feedback: { items: FeedbackEntry[]; gaps: string[] }, again: string,
): string {
  const section = (title: string, items: string[][], gaps: string[], empty: string, limit = SHOWN) => [
    "",
    title,
    ...items.slice(0, limit).flat(),
    ...(items.length > limit ? [`  ${items.length - limit} more not shown: ${again}`] : []),
    ...gaps.map((gap) => `  Gap: ${plain(gap)}`),
    ...(items.length || gaps.length ? [] : [`  ${empty}`]),
  ];
  const { needsYou, landed, reviewerNotes, doneInYourName, stopped, spend } = recap;
  return [
    `repo: ${plain(recap.repo)}`,
    `from: ${recap.from}`,
    `to: ${recap.to}`,
    ...section("Needs you", needsYou.items.map((item) => [
      `  - ${item.action} ${plain(item.id)} ${shown(item.title)}` +
        (item.since ? `, since ${plain(item.since)}` : "") +
        (item.dependents.length ? `, holds up ${shown(item.dependents.join(", "))}` : "") +
        (item.protectedPaths.length ? `, protected: ${shown(item.protectedPaths.join(", "))}` : ""),
      `    next: ${plain(item.next)}` + (item.reason ? `  reason: ${shown(item.reason)}` : ""),
    ]), needsYou.gaps, "Nothing waits for you."),
    ...section("Landed", landed.items.map((item) => [
      `  - ${plain(item.order)} ${shown(item.title)}, landed ${item.at}${item.restored ? " (restored)" : ""}`,
      `    commit: ${plain(item.commit ?? "not recorded")}, changed lines: ${item.changedLines ?? "not recorded"}, ` +
        `first pass: ${item.firstPass === null ? "not recorded" : item.firstPass ? "yes" : "no"}, ` +
        `lead time: ${duration(item.leadMs)}, price: ${usd(item.listPriceUsd)}${item.partial ? " (partial)" : ""}`,
    ]), landed.gaps, "Nothing landed."),
    ...section("Reviewer notes", reviewerNotes.items.map((note) => [
      `  - ${plain(note.order)} ${shown(note.file)}:${note.startLine}-${note.endLine}` +
        (note.landing === note.order ? "" : ` (landed by ${plain(note.landing)})`),
      `    ${shown(note.text)}`,
    ]), reviewerNotes.gaps, "None."),
    ...section("Done in your name", [...doneInYourName.items, ...doneInYourName.undated].map((item) => [
      `  - ${shown(item.at)} ${plain(item.action)} ${shown(item.target)}`,
      ...(item.justification === null ? [] : [`    why: ${shown(item.justification)}`]),
    ]), doneInYourName.gaps, "None."),
    // `--json` does not hold these, so all of them print.
    ...section("Carried by the driver", [...carried.items, ...carried.undated].map((item) => [
      `  - ${shown(item.at)} churn ${item.command} ${shown(item.target)}`,
    ]), carried.gaps, "None.", Infinity),
    ...section("Stopped", stopped.items.map((item) => [
      `  - ${plain(item.at)} ${item.label}: ${item.kind} ${plain(item.id)} ${shown(item.title)}`,
      ...(item.reason === null ? [] : [`    reason: ${shown(item.reason)}`]),
    ]), stopped.gaps, "None."),
    ...section("Agent feedback", feedback.items.map((entry) => [feedbackLine(entry)]), feedback.gaps, "None.", Infinity),
    "",
    "Spend",
    `  list price: ${usd(spend.listPriceUsd)}${spend.partial ? ` (partial: ${spend.unpricedRuns} runs without a price)` : ""}`,
    `  per landing: ${usd(spend.listPriceUsdPerLanding)}`,
    `  orders landed: ${spend.ordersLanded ?? "not recorded"}`,
    `  first-pass share: ${spend.firstPassShare ?? "not recorded"} (${spend.firstPassUnknown} unknown)`,
    `  basis: ${spend.basis}`,
    ...spend.gaps.map((gap) => `  Gap: ${plain(gap)}`),
  ].join("\n");
}

export async function recapCommand(options: RecapOptions, {
  checkout = mainCheckout, clock = () => new Date(), card = configuredCard, reader = readRecap, print = console.log,
}: RecapDeps = {}): Promise<void> {
  const to = clock().getTime();
  const from = startOf(options, to);
  const repo = canonical(checkout(options.repo ?? process.cwd()));
  // The reason a card cannot be loaded is not part of the recap.
  const prices = await card().catch(() => null);
  const source = await reader(repo);
  const recap = recapOf(source, { from, to, card: prices });
  const feedback = feedbackOf(source, from, to);
  if (options.json) return print(inert(JSON.stringify({ ...recap, feedback })));
  const window = options.since !== undefined ? ` --since ${quoted(options.since)}`
    : options.hours !== undefined ? ` --hours ${options.hours}` : "";
  print(textOf(recap, carriedOf(source, { from, to }), feedback, plain(`churn recap --repo ${quoted(repo)}${window} --json`)));
}
