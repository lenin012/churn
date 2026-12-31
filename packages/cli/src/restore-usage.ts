// `churn restore-usage`: fills what earlier attempts of one project lack of their model and harness (ADR 0104).
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { loadUserConfig } from "@churn/definition";
import { assertAdmitted } from "./admission.ts";
import { hasRecords, openAsIs, openDb, setRestoredUsage, usageToRestore } from "./db.ts";
import { definitionFinder } from "./historical-definition.ts";
import { pricingModel } from "./pricing-model.ts";
import { type AttemptRecord, mainCheckout } from "./start.ts";
import { dbDirs } from "./state.ts";
import { transcriptReader } from "./worker-adapter.ts";

type Row = ReturnType<typeof usageToRestore>[number];
type Model = Parameters<typeof setRestoredUsage>[2]["model"];

/** The launch record of a run directory; nothing if it is missing or malformed. */
async function recordIn(runDir: string): Promise<Partial<AttemptRecord> | undefined> {
  try {
    const record: unknown = JSON.parse(await readFile(join(runDir, "attempt.json"), "utf8"));
    return typeof (record as AttemptRecord | null)?.id === "string" ? (record as AttemptRecord) : undefined;
  } catch {
    return undefined;
  }
}

const offsetOf = (record: Partial<AttemptRecord> | undefined) =>
  Number.isSafeInteger(record?.transcriptOffset) && record!.transcriptOffset! >= 0 ? record!.transcriptOffset : undefined;

/** The model that the launch's own part of its transcript shows, if it shows one that can be trusted. */
async function modelFrom(row: Row, record: Partial<AttemptRecord>, path: string, harness: string | null): Promise<Model> {
  const offset = offsetOf(record);
  const from = offset ?? 0;
  const later = await Promise.all(row.laterRunDirs.map(recordIn));
  const offsets = later.filter((next) => next?.transcriptPath === path).map(offsetOf)
    .filter((next) => next !== undefined && next > from) as number[];
  const reading = await transcriptReader(harness)?.direction(path, from, offsets.length ? Math.min(...offsets) : undefined);
  if (!reading?.model) return undefined;
  const { tokens } = reading;
  const agree = tokens !== undefined && tokens.input === row.inputTokens && tokens.cacheRead === row.cacheReadTokens &&
    tokens.cacheCreation === row.cacheCreationTokens && tokens.output === row.outputTokens;
  const startKnown = offset !== undefined || record.resumes === undefined;
  const endKnown = later.every((next) => offsetOf(next) !== undefined);
  if (!agree && !(startKnown && endKnown)) return undefined;
  return {
    id: reading.model,
    source: "restored",
    ...(agree && { calls: reading.modelCalls, cacheLifetimes: reading.cacheLifetimes }),
  };
}

/** The model and harness from the transcript and the record, or else from the role as it was declared at the launch. */
async function foundFor(row: Row, find: ReturnType<typeof definitionFinder>) {
  const own = await recordIn(row.runDir);
  const record = own?.id === row.attemptId ? own : undefined;
  const path = record?.transcriptPath;
  const transcribed = !!path && existsSync(path);
  let harness = typeof record?.harness === "string" ? record.harness : undefined;
  let model = row.legacy && transcribed ? await modelFrom(row, record!, path, harness ?? row.harness) : undefined;
  // A transcript that exists never falls back to the role.
  const infer = row.legacy && !transcribed;
  if (record && (infer || !(harness ?? row.harness))) {
    const definition = await find(record, row.homeCommit);
    const role = definition && Object.hasOwn(definition.roles, record.role!) ? definition.roles[record.role!] : undefined;
    if (role) {
      harness ??= role.harness.type;
      const id = infer ? pricingModel(role.harness) : undefined;
      if (id) model = { id, source: "inferred" };
    }
  }
  return { harness, model };
}

export async function restoreUsage(): Promise<void> {
  const repo = mainCheckout(process.cwd());
  await assertAdmitted(repo);
  const find = definitionFinder(await loadUserConfig(process.env.CHURN_CONFIG_DIR!), repo);
  // By attempt id: a killed move leaves an attempt in two databases.
  const restored = new Set<string>();
  const inferred = new Set<string>();
  const harnessed = new Set<string>();
  const unresolved = new Set<string>();
  for (const { db: path } of dbDirs()) {
    try {
      // A database of other projects only is neither upgraded nor created.
      const asIs = openAsIs(path);
      try {
        if (!hasRecords(asIs, repo)) continue;
      } finally {
        asIs.close();
      }
      const db = openDb(path);
      try {
        // Every file is read before the first write, so that no write lock is held meanwhile.
        const found = [];
        for (const row of usageToRestore(db, repo)) found.push({ id: row.attemptId, ...(await foundFor(row, find)) });
        for (const { id, ...values } of found) {
          const wrote = setRestoredUsage(db, id, values);
          if (wrote.harness) harnessed.add(id);
          if (wrote.model) (values.model!.source === "inferred" ? inferred : restored).add(id);
        }
        // Asked again, because another call may have restored some meanwhile.
        for (const row of usageToRestore(db, repo)) if (row.legacy) unresolved.add(row.attemptId);
      } finally {
        db.close();
      }
    } catch (error) {
      const { message } = error as Error;
      throw new Error(message.includes(path) ? message : `cannot restore usage in ${path}: ${message}`);
    }
  }
  console.log(JSON.stringify({
    repo,
    restoredModelRuns: restored.size,
    inferredModelRuns: inferred.size,
    harnessRuns: harnessed.size,
    unresolvedModelRuns: [...unresolved].filter((id) => !restored.has(id) && !inferred.has(id)).length,
  }));
}
