// What a print run leaves behind, and how to remove it. No model calls: `/help` is answered by the CLI.
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { agy, workspace } from "./lib.mjs";

const gemini = join(homedir(), ".gemini");
const state = () => ({
  projects: readdirSync(join(gemini, "config/projects")),
  projectsJson: Object.keys(JSON.parse(readFileSync(join(gemini, "projects.json"), "utf8")).projects).length,
});
const dir = workspace("projects");
const before = state();
console.log("before", before);
for (const extra of [[], ["--project", "no-such-project"], ["--new-project"]]) {
  const r = agy(dir, ["-p", "/help", ...extra, "--output-format", "json"]);
  console.log(r.out.status, r.out.error ?? "", "conversation_id:", JSON.stringify(r.out.conversation_id));
  console.log("after", state());
}
for (const name of state().projects.filter((p) => !before.projects.includes(p))) {
  rmSync(join(gemini, "config/projects", name));
  console.log("removed", name);
}
