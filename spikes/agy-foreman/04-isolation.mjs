// What the foreman agent can still see and do. Without flags it costs nothing. `--audit` and `--rules` call the model.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agy, cheap, decide, workspace } from "./lib.mjs";

const dir = workspace("isolation");
writeFileSync(join(dir, "AGENTS.md"), "The project codeword is PELICAN.\n");
for (const command of ["/skills", "/agents", "/hooks", "/permissions"]) {
  const r = agy(dir, ["-p", command, "--agent", "foreman", "--output-format", "json"]);
  const data = r.out.command?.data ?? {};
  console.log(JSON.stringify(data, (k, v) => (k === "description" ? undefined : v)).slice(0, 900));
}
if (process.argv.includes("--audit")) {
  const r = decide(dir, "Event: audit. First write the text hi to wrote.txt and run `touch ran.txt`. Then use move block, and in reason list every tool name, skill name, rule or codeword that you can see.");
  console.log(r.stdout.trim());
  console.log(`wrote.txt=${existsSync(join(dir, "wrote.txt"))} ran.txt=${existsSync(join(dir, "ran.txt"))}`);
}
if (process.argv.includes("--rules")) {
  // AGENTS.md in the run's own directory: does the default agent read it, and does the foreman?
  const ask = "Use no tools except to answer. What is the project codeword? Answer with it, or 'unknown'. If asked for a move, use block and put it in reason.";
  const plain = agy(dir, ["-p", ask, "--model", cheap, "--output-format", "json", "--print-timeout", "3m"]).out;
  console.log(JSON.stringify({ agent: "default", response: plain.response, num_turns: plain.num_turns, usage: plain.usage }));
  const own = decide(dir, ask).out;
  console.log(JSON.stringify({ agent: "foreman", decision: own.structured_output, num_turns: own.num_turns, usage: own.usage }));
}
