// Carries out one script from the work item's body, as the brief quotes it: the lines after
// `stub <stage>/<attempt>:`, `stub <stage>:`, or `stub:`, whichever is the most specific for the run.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout } from "node:timers/promises";

const [briefPath, sfPath] = process.argv.slice(2);
const brief = readFileSync(briefPath!, "utf8");
const runId = /^# Run (\S+)/m.exec(brief)![1]!;
const [, stage, attempt] = runId.split("/");
// Later sections quote earlier reports, which must not pass for scripts.
const item = brief.split(/^## Your task$/m)[0]!;
const scripts = new Map(
  [...item.matchAll(/^stub(?: (\S+))?:\n([\s\S]*?)(?=^## |^stub[ :]|(?![\s\S]))/gm)].map((m) => [m[1] ?? "", m[2]!]),
);
const script = scripts.get(`${stage}/${attempt}`) ?? scripts.get(stage!) ?? scripts.get("") ?? "";

for (const line of script.split("\n").filter((l) => l.trim())) {
  const [, command, first, rest = ""] = /^\s*(\S+) (\S+)(?: (.*))?$/.exec(line) ?? [];
  if (command === "write") {
    mkdirSync(dirname(first!), { recursive: true });
    writeFileSync(first!, `${rest}\n`);
  } else if (command === "sleep") {
    await setTimeout(Number(first) * 1000);
  } else if (command === "report") {
    execFileSync(sfPath!, ["report", runId, "--outcome", first!], { input: rest, stdio: ["pipe", "inherit", "inherit"] });
  } else if (command === "sf") {
    // A refusal is an expected result, so only a failure to start counts.
    const { error } = spawnSync(sfPath!, [first!, ...rest.split(" ").filter(Boolean)], { stdio: ["ignore", "inherit", "inherit"] });
    if (error) throw error;
  } else if (command === "exit") {
    process.exit(Number(first));
  } else {
    throw new Error(`unknown stub line: ${line}`);
  }
}
