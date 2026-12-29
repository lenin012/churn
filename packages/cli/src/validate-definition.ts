import { directorySource, loadDefinition, type Source } from "@churn/definition";

export const DEFINITION_COMMAND = "churn validate-definition";

/** The definition of `source` as this runtime's loader reads it. */
export async function validateSource(source: Source): Promise<{ ok: boolean; lines: string[] }> {
  // Without the lookup of the default branch: it runs wt, which can write Git config.
  const { ok, problems } = await loadDefinition({ ...source, defaultBranch: undefined });
  const lines = problems.map(({ level, file, path, message }) =>
    `${level === "warning" ? "warning: " : ""}.factory/${file}${path}: ${message}`);
  return { ok, lines };
}

/** `churn validate-definition`, on the `.factory/` of the current folder. */
export async function validateDefinition(): Promise<void> {
  const { ok, lines } = await validateSource(directorySource(process.cwd()));
  for (const line of lines) console.log(line);
  if (ok) console.log("The factory definition is valid.");
  else process.exitCode = 1;
}
