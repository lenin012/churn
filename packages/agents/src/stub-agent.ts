// Carries out the lines after `stub:` in the work item's body, as the brief quotes it.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout } from "node:timers/promises";

const [briefPath, sfPath] = process.argv.slice(2);
const brief = readFileSync(briefPath!, "utf8");
const runId = /^# Run (\S+)/m.exec(brief)![1]!;
const script = /^stub:\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(brief)?.[1] ?? "";

for (const line of script.split("\n").filter((l) => l.trim())) {
  const [, command, first, rest = ""] = /^\s*(\S+) (\S+)(?: (.*))?$/.exec(line) ?? [];
  if (command === "write") {
    mkdirSync(dirname(first!), { recursive: true });
    writeFileSync(first!, `${rest}\n`);
  } else if (command === "sleep") {
    await setTimeout(Number(first) * 1000);
  } else if (command === "report") {
    execFileSync(sfPath!, ["report", runId, "--outcome", first!], { input: rest, stdio: ["pipe", "inherit", "inherit"] });
  } else if (command === "exit") {
    process.exit(Number(first));
  } else {
    throw new Error(`unknown stub line: ${line}`);
  }
}
