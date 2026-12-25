// Model requests made by this spike's conversations, counted from agy's own transcripts. No model calls.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { work } from "./lib.mjs";

const ids = [...new Set(readFileSync(join(work, "conversations.txt"), "utf8").split("\n").filter(Boolean))];
let total = 0;
for (const id of ids) {
  const path = join(homedir(), ".gemini/antigravity-cli/brain", id, ".system_generated/logs/transcript.jsonl");
  if (!existsSync(path)) continue;
  total += readFileSync(path, "utf8").split("\n").filter((l) => l.includes('"type":"PLANNER_RESPONSE"')).length;
}
console.log(`${ids.length} conversations, ${total} model requests`);
