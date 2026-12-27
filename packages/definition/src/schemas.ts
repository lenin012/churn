import { readdirSync, readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { Problem } from "@churn/contracts";

const ajv = new Ajv2020({ allErrors: true, strict: false });
const directory = new URL("../schemas/", import.meta.url);
for (const name of readdirSync(directory)) {
  if (name.endsWith(".schema.json")) ajv.addSchema(JSON.parse(readFileSync(new URL(name, directory), "utf8")), name);
}

export function pointer(...segments: (string | number)[]): string {
  return segments.map((s) => "/" + String(s).replaceAll("~", "~0").replaceAll("/", "~1")).join("");
}

/** `ref` is a schema file name, with an optional `#/$defs/...`; `at` is where `value` sits in `file`. */
export function schemaProblems(ref: string, value: unknown, file: string, at = ""): Problem[] {
  const validate = ajv.getSchema(ref)!;
  if (validate(value)) return [];
  const problems = new Map<string, Problem>();
  for (const error of validate.errors!) {
    // "if" only repeats that a branch failed; the branch reports its own errors.
    if (error.keyword === "if") continue;
    const key: string | undefined = error.params.missingProperty ?? error.params.additionalProperty;
    const path = at + error.instancePath + (key === undefined ? "" : pointer(key));
    const message = error.params.additionalProperty === undefined ? error.message! : "unknown key";
    problems.set(`${path} ${message}`, { level: "error", file, path, message });
  }
  return [...problems.values()];
}
