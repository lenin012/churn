// Only the last run can reach the model. `--no-finish` repeats the silent failure; it costs about four model requests.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agy, cheap, decide, workspace } from "./lib.mjs";

const dir = workspace("failures");
const json = ["--output-format", "json"];
agy(dir, ["-p", "hi", "--model", "no-such-model", ...json]);
for (const schema of ["{", '{"type":"string"}', "missing.json"]) {
  console.log(agy(dir, ["-p", "hi", "--json-schema", schema, ...json]).stdout.trim().slice(0, 300));
}
console.log(agy(dir, ["-p", "hi", "--agent", "no-such-agent", ...json]).stdout.trim());
console.log(agy(dir, ["-p", "hi", "--settings", '{"hooks":{}}', ...json]).stdout.trim());
console.log(agy(dir, ["-p", "hi", "--conversation", "00000000-0000-0000-0000-000000000000", ...json]).stdout.trim());
console.log(agy(dir, ["-p", "Count to fifty.", "--model", cheap, "--agent", "foreman", "--print-timeout", "1s", ...json]).stdout.trim());

if (process.argv.includes("--no-finish")) {
  const bare = workspace("no-finish");
  const path = join(bare, ".agents/agents/foreman.md");
  writeFileSync(path, readFileSync(path, "utf8").replace("tools: [finish]", "tools: []"));
  const r = decide(bare, "Event: task T1 passed its tests. Task T2 is waiting.");
  console.log(r.stdout.trim());
}
