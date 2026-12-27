import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import type { FactoryDefinition, LoadResult } from "@churn/contracts";
import { directorySource, loadDefinition, type Source } from "../src/index.ts";

export const exampleRepo = fileURLToPath(new URL("fixtures/example", import.meta.url));

export type Files = Record<string, string>; // keyed by path from the repository root

export async function exampleFiles(): Promise<Files> {
  const source = directorySource(exampleRepo);
  const paths = await source.list(".factory");
  return Object.fromEntries(await Promise.all(paths.map(async (p) => [p, (await source.read(p))!])));
}

export function memorySource(files: Files): Source {
  return {
    list: async (directory) => Object.keys(files).filter((p) => p.startsWith(`${directory}/`)),
    read: async (path) => (Object.hasOwn(files, path) ? files[path] : undefined),
  };
}

export const load = (files: Files): Promise<LoadResult> => loadDefinition(memorySource(files));

export async function definitionOf(files: Files): Promise<FactoryDefinition> {
  const result = await load(files);
  assert.ok(result.ok, JSON.stringify(result.problems, null, 2));
  return result.definition;
}

/** Replaces the one occurrence of `from`; a fixture that no longer matches fails loudly. */
export function replace(files: Files, path: string, from: string, to: string): Files {
  assert.equal(files[path]?.split(from).length, 2, `"${from}" must occur once in ${path}`);
  return { ...files, [path]: files[path]!.replace(from, () => to) };
}
