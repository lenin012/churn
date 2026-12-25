import { homedir } from "node:os";
import { join } from "node:path";
import type { CheckRunId, DefinitionHash, ItemId, RunId } from "@sf/contracts";

export type StatePaths = ReturnType<typeof statePaths>;

export function statePaths(env: NodeJS.ProcessEnv) {
  const root = env.SF_STATE_DIR || join(env.HOME || homedir(), ".local/state/software-factories");
  const item = (id: ItemId) => join(root, "items", id);
  const run = (id: RunId) => {
    const [itemId, stage, attempt] = id.split("/");
    return join(item(itemId), "runs", `${stage}-${attempt}`);
  };
  return {
    root,
    lock: join(root, "daemon.lock"),
    log: join(root, "daemon.log"),
    token: join(root, "token"),
    database: join(root, "sf.sqlite"),
    sf: join(root, "bin", "sf"),
    definition: (hash: DefinitionHash) => join(root, "definitions", `${hash}.json`),
    item,
    events: (id: ItemId) => join(item(id), "events.jsonl"),
    run,
    brief: (id: RunId) => join(run(id), "brief.md"),
    outcomes: (id: RunId) => join(run(id), "outcomes.json"),
    result: (id: RunId) => join(run(id), "result.json"),
    checkLog: (id: CheckRunId) => {
      const [itemId, , round, check] = id.split("/");
      return join(item(itemId), "checks", `${round}-${check}.log`);
    },
    bench: (suite: string, time: string) => join(root, "bench", suite, time),
  };
}
