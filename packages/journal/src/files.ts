import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ReportFile, RunId, RunResult } from "@sf/contracts";

async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
}

export async function writeFileAtomic(path: string, text: string): Promise<void> {
  await ensureDir(dirname(path));
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, text, { mode: 0o600, flag: "wx" });
  await rename(temporary, path);
}

/** A worker's process writes result.json, so anything but a well-formed report for this run counts as none. */
export async function readResult(runDir: string, runId: RunId): Promise<RunResult | undefined> {
  let report: Partial<ReportFile> | null;
  try {
    report = JSON.parse(await readFile(join(runDir, "result.json"), "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  if (report?.runId !== runId || typeof report.outcome !== "string" || typeof report.text !== "string") return undefined;
  return { outcome: report.outcome, text: report.text };
}
