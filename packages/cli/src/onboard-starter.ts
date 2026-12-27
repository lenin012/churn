// The `.factory/` that onboarding gives a repository that has none.
import { fileURLToPath } from "node:url";
import { directorySource } from "@churn/definition";

export interface StarterMetadata {
  id: string;
  account: string;
  owner: string;
  name: string;
  target: string;
}

const source = directorySource(fileURLToPath(new URL("../assets/", import.meta.url)));

/** The fixed goal of the order that adapts the starter to the repository, for the owner to hand in. */
export async function adaptationGoal(): Promise<string> {
  return (await source.read("adapt-home.md"))!;
}

/** The models of the starter's pi roles, by role. */
export type StarterModels = Record<"curator" | "foreman" | "lead", string>;

/** The starter's files by their path from the repository root. `models` takes the place of the pi roles' own. */
export async function renderStarter(metadata: StarterMetadata, models?: StarterModels): Promise<Record<string, string>> {
  const paths = (await source.list("starter-factory")).sort();
  const files = await Promise.all(
    paths.map(async (path) => {
      const file = path.slice("starter-factory/".length);
      let text = (await source.read(path))!;
      if (file === "factory.yaml") {
        // A JSON string is a YAML string. One pass with a function, so that a value is never read as a token or pattern.
        text = text.replace(/"\{\{(id|account|owner|name|target)\}\}"/g, (_, key: keyof StarterMetadata) =>
          JSON.stringify(metadata[key]),
        );
      }
      const role = /^workers\/(curator|foreman|lead)\/worker\.md$/.exec(file)?.[1] as keyof StarterModels | undefined;
      // The first such line is the frontmatter's.
      if (models && role) text = text.replace(/^  model: .*$/m, () => `  model: ${JSON.stringify(models[role])}`);
      return [`.factory/${file}`, text] as const;
    }),
  );
  return Object.fromEntries(files);
}
