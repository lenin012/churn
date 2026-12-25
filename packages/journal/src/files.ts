import { randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { DefinitionHash, FactoryDefinition, ReportFile, RunId, RunResult } from "@sf/contracts";
import type { StatePaths } from "./paths.ts";

export async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
}

export async function writeFileAtomic(path: string, text: string): Promise<void> {
  await ensureDir(dirname(path));
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, text, { mode: 0o600, flag: "wx" });
  await rename(temporary, path);
}

export async function readIfExists(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function saveDefinition(paths: StatePaths, hash: DefinitionHash, definition: FactoryDefinition): Promise<void> {
  const path = paths.definition(hash);
  if ((await readIfExists(path)) === undefined) await writeFileAtomic(path, JSON.stringify(definition));
}

export async function readDefinition(paths: StatePaths, hash: DefinitionHash): Promise<FactoryDefinition> {
  return JSON.parse(await readFile(paths.definition(hash), "utf8"));
}

/** A worker's process writes result.json, so anything but a well-formed report for this run counts as none. */
export async function readResult(paths: StatePaths, runId: RunId): Promise<RunResult | undefined> {
  const text = await readIfExists(paths.result(runId));
  if (text === undefined) return undefined;
  let report: Partial<ReportFile> | null;
  try {
    report = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (report?.runId !== runId || typeof report.outcome !== "string" || typeof report.text !== "string") return undefined;
  return { outcome: report.outcome, text: report.text };
}

/** The API token, created on first use and kept across restarts. */
export async function ensureToken(paths: StatePaths): Promise<string> {
  await ensureDir(paths.root);
  const existing = await readIfExists(paths.token);
  if (existing !== undefined) {
    await chmod(paths.token, 0o600);
    return existing.trim();
  }
  const token = randomBytes(32).toString("base64url");
  await writeFileAtomic(paths.token, `${token}\n`);
  return token;
}
