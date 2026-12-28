// The writes of an owner console whose outcome is not known yet (ADR 0075): one private file for each, made before
// the call, so that a retry can use the same key. It holds a hash of the text and never the text. It is copied with the
// extension, so this uses Node built-ins only.
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** What must all be the same for a retry to use the key again. */
export interface Intent {
  command: "curate new" | "curate answer" | "curate hand-in" | "grant-run" | "delegate-run";
  /** For `grant-run`, the grant or packet, and nothing for a new grant. */
  request: string | null;
  /** For `grant-run`, the grant's version or the packet's state key. */
  revision: string | null;
  origin: "owner" | "external";
  /** The SHA-256 of the text, or nothing for a command without one. */
  textHash: string | null;
}

export interface Operation extends Intent {
  key: string;
  at: string;
}

const FIELDS = ["command", "request", "revision", "origin", "textHash"] as const;

export function operations(dir: string) {
  const file = (key: string) => join(dir, `${key}.json`);

  const pending = (): Operation[] => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return [];
    }
    return names.filter((name) => name.endsWith(".json")).flatMap((name) => {
      try {
        return [JSON.parse(readFileSync(join(dir, name), "utf8")) as Operation];
      } catch {
        // Cut off while it was written, so its call never started.
        return [];
      }
    });
  };

  return {
    pending,
    /** The pending operation of this intent that `retries` picks, or else a new one, which is stored. */
    begin(intent: Intent, retries: (operation: Operation) => boolean): { operation: Operation; retried: boolean } {
      const found = pending().find((operation) =>
        retries(operation) && FIELDS.every((field) => operation[field] === intent[field]));
      if (found) return { operation: found, retried: true };
      const operation = { key: randomUUID(), ...intent, at: new Date().toISOString() };
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(file(operation.key), JSON.stringify(operation), { mode: 0o600, flag: "wx" });
      return { operation, retried: false };
    },
    end(key: string): void {
      rmSync(file(key), { force: true });
    },
  };
}
