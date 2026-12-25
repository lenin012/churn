import { stat } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import type { Engine, FactoryView, ItemId, Live, Views, WorkItem } from "@sf/contracts";
import { readDefinition } from "@sf/journal";
import { adapterFor, type Context } from "./context.ts";

export interface RuntimeViews extends Views {
  /** Sends a `factory` message for each view that changed since the last call. */
  refresh(): Promise<void>;
  close(): void;
}

export function createViews(context: Context, engine: Engine, working: () => ItemId[]): RuntimeViews {
  const listeners = new Set<(message: Live) => void>();
  const publish = (message: Live) => {
    for (const listener of listeners) listener(message);
  };
  const shown = new Map<string, FactoryView>();
  const sizes = new Map<string, number>(); // transcript path -> size when last read

  async function factories(): Promise<FactoryView[]> {
    const user = await context.config();
    const views: FactoryView[] = [];
    for (const { id, applied } of await engine.factories()) {
      const path = await context.findRepo(user, id);
      if (!path) continue;
      views.push({
        id,
        name: applied ? (await readDefinition(context.paths, applied)).name : id,
        path,
        ...(applied ? { applied } : {}),
        foreman: user.foremanModel !== undefined,
      });
    }
    return views;
  }

  async function direction(item: WorkItem) {
    const run = item.runs.at(-1);
    if (!run?.transcriptPath) return undefined;
    const definition = await readDefinition(context.paths, item.definition);
    return adapterFor(context, definition, run.role).direction(run.transcriptPath);
  }

  async function poll() {
    for (const id of working()) {
      const item = await engine.item(id);
      const path = item?.runs.at(-1)?.transcriptPath;
      if (!item || !path) continue;
      const size = (await stat(path).catch(() => undefined))?.size;
      if (size === undefined || size === sizes.get(path)) continue;
      sizes.set(path, size);
      const found = await direction(item);
      if (found) publish({ type: "direction", item: id, direction: found });
    }
  }

  let polling = false;
  const timer = setInterval(() => {
    if (polling || listeners.size === 0) return;
    polling = true;
    poll()
      .catch((error) => context.log(`direction: ${error}`))
      .finally(() => (polling = false));
  }, context.timing.directionMs);

  return {
    factories,
    direction,

    async diff(item) {
      if (item.mergedAs) return "";
      const worktree = await context.wt.find(await context.repo(item.factory), item.branch);
      return worktree ? context.wt.diff(worktree.path, (await readDefinition(context.paths, item.definition)).merge.target) : "";
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    async refresh() {
      for (const factory of await factories()) {
        if (isDeepStrictEqual(shown.get(factory.id), factory)) continue;
        shown.set(factory.id, factory);
        publish({ type: "factory", factory });
      }
    },

    close: () => clearInterval(timer),
  };
}
