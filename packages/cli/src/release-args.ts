import type { UpdateOptions } from "./release-update.ts";

type Values = Record<string, string | boolean | undefined>;

export function parseReleaseIntake<T extends { positionals: string[] }>(parse: (strict: boolean) => T): T {
  try {
    return parse(true);
  } catch (error) {
    const { positionals } = parse(false);
    if (positionals[0] === "release" && positionals[1] === "cut") {
      throw new Error("usage: churn release cut <version>");
    }
    throw error;
  }
}

export function readReleaseArgs(positionals: string[], values: Values):
  | { kind: "cut"; version: string }
  | { kind: "release"; order: string }
  | { kind: "releases" }
  | { kind: "update"; options: UpdateOptions }
  | undefined {
  const [command, first] = positionals;
  const names = Object.keys(values);
  if (command === "release" && first === "cut") {
    const version = positionals[2];
    if (positionals.length !== 3 || !version?.trim() || names.length) throw new Error("usage: churn release cut <version>");
    return { kind: "cut", version };
  }
  if (command === "release" && first && positionals.length === 2) return { kind: "release", order: first };
  if (command === "releases" && positionals.length === 1 && !names.length) return { kind: "releases" };
  if (command === "update" && positionals.length === 1 &&
    names.every((name) => ["commit", "rollback", "restore-backup", "preview"].includes(name)) &&
    values.commit !== "" && !(values.rollback && values.commit !== undefined) &&
    (values.rollback || !values["restore-backup"]) && !(values.preview && (values.rollback || values["restore-backup"]))) {
    return { kind: "update", options: {
      commit: values.commit as string | undefined, rollback: values.rollback as boolean | undefined,
      restoreBackup: values["restore-backup"] as boolean | undefined, preview: values.preview as boolean | undefined,
    } };
  }
}
