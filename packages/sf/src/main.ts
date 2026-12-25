import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { writeReport } from "@sf/agents";
import { statePaths } from "@sf/journal";
import { attempt } from "./attempt.ts";
import { start } from "./start.ts";

const usage = `usage:
  sf start <role> --brief <file> --order <slug> [--repo <path>]
  sf attempt <run directory>
  sf report <attempt id> <outcome> [--summary <text>]`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { brief: { type: "string" }, order: { type: "string" }, repo: { type: "string" }, summary: { type: "string" } },
  });
  const [command, first, second] = positionals;
  // ADR 0022: a worker may only report.
  if (process.env.SF_WORKER && command !== "report") throw new Error("a worker may only run sf report");

  // Absolute, so that the shim, the adapter, and the labels name the same directories from anywhere.
  process.env.SF_STATE_DIR = resolve(statePaths(process.env).root);
  process.env.SF_CONFIG_DIR = resolve(process.env.SF_CONFIG_DIR || join(homedir(), ".config/software-factories"));

  if (command === "start" && first && values.brief && values.order) {
    await start({ role: first, brief: values.brief, order: values.order, repo: values.repo });
  } else if (command === "attempt" && first) {
    await attempt(resolve(first));
  } else if (command === "report" && first && second) {
    await writeReport(statePaths(process.env).attempt(first), first, { outcome: second, text: values.summary ?? "" });
  } else {
    throw new Error(usage);
  }
}

await main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
