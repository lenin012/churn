// The typed counterpart of `homePatchOf` and of the write in `completeHomePatch`, on the caller's `DatabaseSync`.
import type { DatabaseSync } from "node:sqlite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-sqlite";
import { homePatches } from "./primary/schema.ts";

const clients = new WeakMap<DatabaseSync, ReturnType<typeof drizzle>>();

/** One Drizzle instance for each handle, so that exported functions can go on taking a `DatabaseSync`. */
export function orm(client: DatabaseSync) {
  let found = clients.get(client);
  if (!found) clients.set(client, found = drizzle({ client }));
  return found;
}

export function homePatchOf(db: DatabaseSync, orderId: string) {
  return orm(db)
    .select({
      base: homePatches.baseCommit,
      patch: homePatches.patchPath,
      reviewed: homePatches.reviewed,
      proposed: homePatches.proposedPath,
      tree: homePatches.tree,
    })
    .from(homePatches)
    .where(eq(homePatches.orderId, orderId))
    .get();
}

export function writePatch(db: DatabaseSync, orderId: string, attemptId: string, patchPath: string, readyAt: string) {
  orm(db).update(homePatches).set({ attemptId, patchPath, readyAt }).where(eq(homePatches.orderId, orderId)).run();
}

/** Never called: `tsc` must refuse each marked line, and fails the run if it accepts one. */
export function rejected(db: DatabaseSync) {
  // @ts-expect-error a column that the table does not have
  orm(db).update(homePatches).set({ patch_pat: "x" });
  // @ts-expect-error a number where the column holds text
  orm(db).update(homePatches).set({ patchPath: 1 });
  // @ts-expect-error an insert without the required `baseCommit`
  orm(db).insert(homePatches).values({ orderId: "o" });
  // @ts-expect-error a field that the row does not have
  homePatchOf(db, "o")?.patchPath;
  // @ts-expect-error `patch` can be null
  const patch: string = homePatchOf(db, "o")!.patch;
  // @ts-expect-error the result is a row, not a promise
  homePatchOf(db, "o")?.then;
  return patch;
}
