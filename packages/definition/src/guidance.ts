import { posix } from "node:path";
import type { Role } from "@churn/contracts";
import type { Document } from "./documents.ts";
import { normalizeText } from "./parse.ts";
import { pointer } from "./schemas.ts";
import type { Source } from "./sources.ts";
import type { Report } from "./roles.ts";

/** Reads every guidance file the factory or a worker names, keyed by the name as written. */
export async function readGuidance(source: Source, documents: Document[], report: Report): Promise<Map<string, Role["guidance"][number]>> {
  const files = new Map<string, Role["guidance"][number]>();
  for (const { kind, file, data } of documents) {
    if (kind !== "factory" && kind !== "worker") continue;
    const at = kind === "factory" ? "/workerDefaults" : "";
    const named: string[] = (kind === "factory" ? data.workerDefaults : data)?.["x-churn"]?.guidance ?? [];
    for (const [i, name] of named.entries()) {
      const problem = (message: string) => report(file, at + pointer("x-churn", "guidance", i), message);
      const path = posix.normalize(name);
      if (posix.isAbsolute(path) || path === ".." || path.startsWith("../")) {
        problem(`${name} must be inside the repository`);
        continue;
      }
      const text = await source.read(path);
      if (text === undefined) problem(`${name} does not exist`);
      else files.set(name, { path, text: normalizeText(text) });
    }
  }
  return files;
}

/** Whether the Markdown has an `@path` import outside code, where Claude Code would follow it. */
function hasImport(text: string): boolean {
  const prose = text.replace(/^(```|~~~)[\s\S]*?^\1/gm, "").replace(/`[^`\n]*`/g, "");
  return /(^|\s)@[\w.~-]*[/.]\w/m.test(prose);
}

export async function guidanceWarnings(source: Source, roles: Role[], warn: Report): Promise<void> {
  const listed = new Map(roles.flatMap((role) => role.guidance).map((g) => [g.path, g.text]));
  // Problem.file is relative to .factory/, so a repository file is one level up.
  for (const name of ["CLAUDE.md", "AGENTS.md"]) {
    if (!listed.has(name) && (await source.read(name)) !== undefined) warn(`../${name}`, "", "no role lists this file as guidance");
  }
  for (const [path, text] of listed) {
    if (hasImport(text)) warn(`../${path}`, "", "an @ import is not followed");
  }
  const wt = await source.read(".config/wt.toml");
  if (wt !== undefined && /^\s*\[{0,2}\s*pre-merge\b/m.test(wt)) warn("../.config/wt.toml", "", "a pre-merge hook is configured");
}
