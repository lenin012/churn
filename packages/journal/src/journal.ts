import { appendFileSync, closeSync, fstatSync, openSync, readSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { Journal, JournalEvent } from "@sf/contracts";
import { ensureDir } from "./files.ts";
import type { StatePaths } from "./paths.ts";

export function createJournal(paths: StatePaths): Journal {
  return {
    async append(item, event) {
      await ensureDir(paths.item(item));
      // Synchronous, so that two appends in this process cannot interleave.
      const file = openSync(paths.events(item), "a+", 0o600);
      try {
        const { size } = fstatSync(file);
        const last = Buffer.alloc(1);
        if (size > 0) readSync(file, last, 0, 1, size - 1);
        // A crash can leave half a line. Starting a new line keeps this event apart from it.
        const separator = size > 0 && last.toString() !== "\n" ? "\n" : "";
        appendFileSync(file, `${separator}${JSON.stringify(event)}\n`);
      } finally {
        closeSync(file);
      }
    },

    async read(item, after = 0) {
      let bytes: Buffer;
      try {
        bytes = await readFile(paths.events(item));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return { events: [], next: 0 };
        throw error;
      }
      const events: JournalEvent[] = [];
      // Keys are collected from the start of the file, so a repeat past `after` stays hidden.
      const seen = new Set<string>();
      let start = 0;
      for (let end = bytes.indexOf("\n"); end !== -1; end = bytes.indexOf("\n", start)) {
        const event = parseLine(bytes.toString("utf8", start, end));
        if (event && !seen.has(event.key)) {
          seen.add(event.key);
          if (start >= after) events.push(event);
        }
        start = end + 1;
      }
      return { events, next: start };
    },
  };
}

function parseLine(line: string): JournalEvent | undefined {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}
