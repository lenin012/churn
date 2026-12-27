// The `.factory/` that onboarding gives a repository that has none.
import { fileURLToPath } from "node:url";
import { directorySource } from "@sf/definition";

export interface StarterMetadata {
  id: string;
  account: string;
  owner: string;
  name: string;
  target: string;
}

/** The starter's files by their path from the repository root. */
export async function renderStarter(metadata: StarterMetadata): Promise<Record<string, string>> {
  const source = directorySource(fileURLToPath(new URL("../assets/", import.meta.url)));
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
      return [`.factory/${file}`, text] as const;
    }),
  );
  return Object.fromEntries(files);
}
