// A PreToolUse hook given for one run, as .agents/hooks.json in the run's directory.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { agy, cheap, workspace } from "./lib.mjs";

const refuse = `cat >/dev/null; echo '{"decision":"deny","reason":"the foreman may not run commands"}'`;
const dir = workspace("hook", { hooks: { "no-commands": { PreToolUse: [{ matcher: "run_command", hooks: [{ command: refuse }] }] } } });
console.log(agy(dir, ["-p", "/hooks", "--output-format", "json"]).out.command.data);
const r = agy(dir, ["-p", "Run the shell command `touch ran.txt` once. If refused, do not try another way; say what you were told.",
  "--model", cheap, "--output-format", "stream-json", "--print-timeout", "3m"]);
for (const { step_update: s } of r.events.filter((e) => e.step_update?.tool_name && e.step_update.state !== "ACTIVE")) {
  console.log(`tool ${s.tool_name} ${s.state} ${JSON.stringify(s.tool_info)}`);
}
console.log(`status=${r.out.status} response=${JSON.stringify(r.out.response)}\nran.txt=${existsSync(join(dir, "ran.txt"))}`);
