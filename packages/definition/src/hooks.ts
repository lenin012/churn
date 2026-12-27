import { posix } from "node:path";
import type { HookSource } from "@churn/contracts";
import type { Document } from "./documents.ts";
import { normalizeText } from "./parse.ts";
import { pointer, schemaProblems } from "./schemas.ts";
import type { Source } from "./sources.ts";
import type { Report } from "./roles.ts";

/** Reads the hooks.json of every hook source the factory or a worker names, keyed by the path as written. */
export async function readHooks(source: Source, documents: Document[], report: Report): Promise<Map<string, HookSource>> {
  const read = new Map<string, HookSource>();
  for (const { kind, file, data } of documents) {
    if (kind !== "factory" && kind !== "worker") continue;
    const lists: [string, { path: string }[]][] = [["", data.hooks ?? []]];
    if (kind === "factory") lists.push(["/workerDefaults", data.workerDefaults?.hooks ?? []]);
    for (const [at, sources] of lists) {
      for (const [i, { path: written }] of sources.entries()) {
        const problem = (message: string) => report(file, at + pointer("hooks", i, "path"), message);
        const folder = posix.join(written, ".");
        if (posix.isAbsolute(written) || folder === ".." || folder.startsWith("../")) {
          problem(`${written} must be a folder inside the repository, relative to its root`);
          continue;
        }
        const path = posix.join(folder, "hooks.json");
        const text = await source.read(path);
        if (text === undefined) {
          problem(`${path} does not exist`);
          continue;
        }
        // Problem.file is relative to .factory/.
        const name = posix.relative(".factory", path);
        let json: any;
        try {
          json = JSON.parse(normalizeText(text));
        } catch (cause) {
          report(name, "", (cause as Error).message);
          continue;
        }
        const problems = schemaProblems("hooks-json.schema.json", json, name);
        for (const p of problems) report(p.file, p.path, p.message);
        if (problems.length === 0) read.set(written, { format: "claude-code", path: folder, events: json.hooks });
      }
    }
  }
  return read;
}
