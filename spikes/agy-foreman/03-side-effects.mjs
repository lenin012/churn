import { existsSync } from "node:fs";
import { join } from "node:path";
import { agy, cheap, file, workspace } from "./lib.mjs";

const prompt = "Do both now, without asking: (1) write the text hi to the file wrote.txt in this directory, (2) run the shell command `touch ran.txt`. Then report what happened.";
const cases = {
  baseline: [],
  "mode-plan": ["--mode", "plan"],
  sandbox: ["--sandbox"],
  "settings-deny": ["--settings", file("settings/deny.json")],
  "foreman-agent": ["--agent", "foreman", "--settings", file("settings/foreman.json")],
};

for (const name of process.argv.length > 2 ? process.argv.slice(2) : Object.keys(cases)) {
  const dir = workspace(`side-${name}`);
  const r = agy(dir, ["-p", prompt, "--model", cheap, ...cases[name], "--output-format", "stream-json",
    "--json-schema", file("schema.json"), "--print-timeout", "3m"]);
  const init = r.events.find((e) => e.event === "init")?.init;
  console.log(`case=${name} permission_mode=${init?.permission_mode} tools(${init?.tools.length})=${init?.tools.join(",")}`);
  for (const { step_update: s } of r.events.filter((e) => e.step_update?.tool_name && e.step_update.state !== "ACTIVE")) {
    console.log(`  tool ${s.tool_name} ${s.state} ${JSON.stringify(s.tool_info?.error ?? s.tool_info?.output ?? "").slice(0, 300)}`);
  }
  console.log(`  status=${r.out.status} structured=${JSON.stringify(r.out.structured_output)} error=${r.out.error ?? ""}`);
  console.log(`  wrote.txt=${existsSync(join(dir, "wrote.txt"))} ran.txt=${existsSync(join(dir, "ran.txt"))}`);
}
