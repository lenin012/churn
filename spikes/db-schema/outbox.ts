// The typed counterpart of `savedResult` and `once`. The transaction stays the product's own, on the raw handle.
import type { DatabaseSync } from "node:sqlite";
import { and, eq } from "drizzle-orm";
import { transaction } from "./connection.ts";
import { orm } from "./home-patches.ts";
import { commandKeys } from "./primary/schema.ts";

export type KeyedCommand = "say" | "curate new" | "curate answer" | "curate hand-in" | "curate discard";

/** What the first call stored. It is `unknown`: the schema types the column, not the JSON inside it. */
export function savedResult(db: DatabaseSync, command: KeyedCommand, key: string): unknown {
  const row = orm(db)
    .select({ result: commandKeys.result })
    .from(commandKeys)
    .where(and(eq(commandKeys.command, command), eq(commandKeys.key, key)))
    .get();
  return row && JSON.parse(row.result);
}

/** As `once` of the product. Without `check`, a repeat trusts the stored JSON to be a `T`, as the product does. */
export function once<T>(
  db: DatabaseSync,
  command: KeyedCommand,
  key: string | undefined,
  work: () => T,
  check?: (value: unknown) => value is T,
): { result: T; repeated: boolean } {
  return transaction(db, () => {
    if (key !== undefined) {
      const saved = savedResult(db, command, key);
      if (saved !== undefined) {
        if (check && !check(saved)) throw new Error(`the saved result of ${command} ${key} has another shape`);
        return { result: saved as T, repeated: true };
      }
    }
    const result = work();
    if (key !== undefined) {
      orm(db).insert(commandKeys).values({ command, key, result: JSON.stringify(result), at: new Date().toISOString() }).run();
    }
    return { result, repeated: false };
  });
}
