import type { Problem } from "@churn/contracts";
import { parseFile, type Parsed } from "./parse.ts";
import { pointer, schemaProblems } from "./schemas.ts";

type Kind = "factory" | "worker" | "runner" | "suite" | "task" | "scorer" | "automation" | "webhook";

export interface Document extends Parsed {
  file: string;
  kind: Kind;
  name: string; // from the path: worker, runner, suite or task name
  suite?: string; // for a task
}

const layout: [RegExp, Kind, string][] = [
  [/^factory\.yaml$/, "factory", "factory"],
  [/^workers\/([^@/][^/]*)\/worker\.md$/, "worker", "worker"],
  [/^runners\/([^@/][^/]*)\.yaml$/, "runner", "runner"],
  [/^benchmarks\/([^/]+)\/suite\.yaml$/, "suite", "benchmark-suite"],
  [/^benchmarks\/([^/]+)\/tasks\/([^/]+)\.yaml$/, "task", "benchmark-task"],
  [/^scorers\/([^@/][^/]*)\/scorer\.md$/, "scorer", "scorer"],
  [/^automations\/([^@/][^/]*)\/automation\.md$/, "automation", "automation"],
  [/^webhooks\/([^/]+)\.yaml$/, "webhook", "webhook"],
];

// Where x-churn is read: JSON pointer of the object that carries it, and the definition in x-churn.schema.json.
const xchurnPlaces: Partial<Record<Kind, [RegExp, string][]>> = {
  factory: [
    [/^$/, "factory"],
    [/^\/workerDefaults$/, "worker"],
    [/^\/blueprint\/stages\/[^/]+$/, "stage"],
    [/^\/blueprint\/stages\/[^/]+\/gates\/[^/]+$/, "gate"],
    [/^\/blueprint\/stages\/[^/]+\/to\/\d+$/, "edge"],
  ],
  worker: [[/^$/, "worker"]],
  runner: [[/^$/, "runner"]],
  task: [[/^$/, "task"]],
};

/** Parses and schema-checks every resource file. A file that fails to parse is left out. */
export function readDocuments(files: Record<string, string>): { documents: Document[]; problems: Problem[] } {
  const documents: Document[] = [];
  const problems: Problem[] = [];
  const error = (file: string, path: string, message: string) => problems.push({ level: "error", file, path, message });

  for (const file of Object.keys(files).sort()) {
    if (file.startsWith("imports/") || /^(workers|runners|scorers|automations|routers)\/@/.test(file)) {
      error(file, "", "imports and shared components are not supported");
      continue;
    }
    for (const [pattern, kind, schema] of layout) {
      const match = pattern.exec(file);
      if (match === null) continue;
      let parsed: Parsed;
      try {
        parsed = parseFile(file, files[file]!);
      } catch (cause) {
        error(file, "", (cause as Error).message);
        continue;
      }
      const task = kind === "task";
      documents.push({ ...parsed, file, kind, name: (task ? match[2] : match[1]) ?? "", suite: task ? match[1] : undefined });
      problems.push(...schemaProblems(`${schema}.schema.json`, parsed.data, file));
    }
  }

  for (const { kind, file, data } of documents) {
    const places = xchurnPlaces[kind] ?? [];
    // `at` is where `places` sees the value; `prefix` is what stands before that in the file.
    const walk = (value: unknown, at: string, prefix = ""): void => {
      if (typeof value !== "object" || value === null) return;
      for (const [key, child] of Object.entries(value)) {
        if (key !== "x-churn") walk(child, at + pointer(key), prefix);
        else if (!places.some(([pattern]) => pattern.test(at)))
          error(file, prefix + at + "/x-churn", "x-churn is not read on this object");
      }
    };
    walk(data, "");

    // Checked from the object's side so that a required x-churn that is absent is reported too.
    const check = (object: any, definition: string, at: string) =>
      problems.push(...schemaProblems(`x-churn.schema.json#/$defs/${definition}`, object?.["x-churn"] ?? {}, file, at + "/x-churn"));
    const checkStages = (blueprint: any, prefix: string) => {
      for (const [name, stage] of Object.entries<any>(blueprint?.stages ?? {})) {
        const at = prefix + pointer("stages", name);
        check(stage, "stage", at);
        for (const [gate, value] of Object.entries(stage?.gates ?? {})) check(value, "gate", at + pointer("gates", gate));
        if (Array.isArray(stage?.to)) stage.to.forEach((edge: unknown, i: number) => check(edge, "edge", at + pointer("to", i)));
      }
    };
    if (kind === "factory") {
      check(data, "factory", "");
      check(data.workerDefaults, "worker", "/workerDefaults");
      // The worker schema allows it, but it is an opt-in of one role (ADR 0102).
      if (data.workerDefaults?.["x-churn"]?.promptCacheTtl !== undefined)
        error(file, "/workerDefaults/x-churn/promptCacheTtl", "set promptCacheTtl on each role, not in workerDefaults");
      checkStages(data.blueprint, "/blueprint");
      for (const [id, lane] of Object.entries<any>(data["x-churn"]?.lanes ?? {})) {
        if (lane?.blueprint === undefined) continue;
        const prefix = pointer("x-churn", "lanes", id);
        const at = prefix + "/blueprint";
        problems.push(...schemaProblems("factory.schema.json#/$defs/blueprint", lane.blueprint, file, at));
        walk({ blueprint: lane.blueprint }, "", prefix);
        checkStages(lane.blueprint, at);
      }
    } else if (places.length > 0) {
      check(data, places[0]![1], "");
    }
  }
  return { documents, problems };
}
