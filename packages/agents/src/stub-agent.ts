// Carries out one script from the brief: the lines after `stub <role>/<n>:`, `stub <role>:`,
// or `stub:`, whichever is the most specific for the attempt.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout } from "node:timers/promises";

const [briefPath, sfPath] = process.argv.slice(2);
const brief = readFileSync(briefPath!, "utf8");
const attemptId = /^# Attempt (\S+)/m.exec(brief)![1]!;
const [, role, n] = attemptId.split("/");
const scripts = new Map(
  [...brief.matchAll(/^stub(?: (\S+))?:\n([\s\S]*?)(?=^## |^stub[ :]|(?![\s\S]))/gm)].map((m) => [m[1] ?? "", m[2]!]),
);
const script = scripts.get(`${role}/${n}`) ?? scripts.get(role!) ?? scripts.get("") ?? "";

for (const line of script.split("\n").filter((l) => l.trim())) {
  const [, command, first, rest = ""] = /^\s*(\S+) (\S+)(?: (.*))?$/.exec(line) ?? [];
  if (command === "write") {
    mkdirSync(dirname(first!), { recursive: true });
    writeFileSync(first!, `${rest}\n`);
  } else if (command === "sleep") {
    await setTimeout(Number(first) * 1000);
  } else if (command === "report") {
    execFileSync(sfPath!, ["report", attemptId, first!, "--summary", rest], { stdio: "inherit" });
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
