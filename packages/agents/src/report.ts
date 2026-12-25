import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ReportFile, RunId, RunResult } from "@sf/contracts";

/** `sf report`: writes result.json, if the outcome is one that outcomes.json lists. */
export async function writeReport(runDir: string, runId: RunId, { outcome, text }: RunResult): Promise<void> {
  const allowed: string[] = JSON.parse(await readFile(join(runDir, "outcomes.json"), "utf8"));
  if (!allowed.includes(outcome)) {
    throw new Error(`"${outcome}" is not an outcome of this run; use one of: ${allowed.join(", ")}`);
  }
  const report: ReportFile = { runId, outcome, text, reportedAt: new Date().toISOString() };
  const path = join(runDir, "result.json");
  await writeFile(`${path}.tmp`, `${JSON.stringify(report)}\n`, { mode: 0o600 });
  await rename(`${path}.tmp`, path);
}
