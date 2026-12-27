// What to show of a check's log: its end, and before that the first failures that the end may have pushed out.
import { readFileSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";

const EARLY_LINES = 40;
const LINE_CHARS = 200;
const AFTER_CUE = 4;
// Bounded, so that one summary and the passing output after it leave room for a later one.
const AFTER_SUMMARY = 12;
const SUMMARY = /^\W*failing tests:/i;
// TAP, the TypeScript compiler, cross marks, and the upper-case verdicts of many runners.
const CUE = /^\s*(?:not ok\b|[✖✗✘×])|\berror TS\d+:|\bFAIL(?:ED)?\b/;

export function excerpt(logPath: string, tailLines: number, maxChars = Infinity): string {
  const output = readFileSync(logPath, "utf8").replace(/\n$/, "");
  if (!output) return "";
  const lines = output.split("\n");
  const plain = lines.map((line) => stripVTControlCharacters(line));
  const tailStart = Math.max(0, lines.length - tailLines);

  const early = new Set<number>();
  // The summary goes first, so that many inline cues do not take its room.
  for (const [cue, length] of [[SUMMARY, AFTER_SUMMARY + 1], [CUE, AFTER_CUE + 1]] as const) {
    for (let i = 0; i < tailStart; i++) {
      if (!cue.test(plain[i]!)) continue;
      for (let j = i; j < Math.min(i + length, tailStart) && early.size < EARLY_LINES; j++) early.add(j);
    }
  }

  const render = (picked: Set<number>) => {
    const shown: string[] = [];
    let last: number | undefined;
    for (const i of [...picked].sort((a, b) => a - b)) {
      if (last !== undefined && i > last + 1) shown.push("…");
      shown.push(lines[i]!.slice(0, Math.min(LINE_CHARS, maxChars)));
      last = i;
    }
    return shown.join("\n");
  };
  const picked = new Set<number>();
  const take = (indexes: Iterable<number>, limit: number) => {
    for (const i of indexes) {
      if (picked.has(i)) continue;
      picked.add(i);
      if (render(picked).length <= limit) continue;
      picked.delete(i);
      break;
    }
  };
  // Half the room is held for the early lines, so that a long tail cannot crowd them out.
  take(early, maxChars / 2);
  take(Array.from({ length: lines.length - tailStart }, (_, n) => lines.length - 1 - n), maxChars);
  take(early, maxChars);
  return render(picked);
}
