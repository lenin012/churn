// Churn's `line-assembly` lane, the starter's and the request in the guide are one lane (ADR 0116).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { directorySource, loadDefinition, type Source } from "@churn/definition";
import { isLineAssembly } from "../../src/line-assembly.ts";
import { renderStarter } from "../../src/onboard-starter.ts";

const root = fileURLToPath(new URL("../../../..", import.meta.url));
const files = await renderStarter({ id: "x", account: "x", owner: "x", name: "x", target: "main" });
const starter: Source = {
  list: async (directory) => Object.keys(files).filter((path) => path.startsWith(`${directory}/`)),
  read: async (path) => files[path],
};

async function loaded(source: Source) {
  const result = await loadDefinition(source);
  assert.deepEqual(result.problems.filter(({ level }) => level === "error"), []);
  assert.ok(result.ok);
  return result.definition;
}

const prompts = ["plan", "implement", "review"].map((stage) => `.factory/stages/line-assembly-${stage}.md`);

test("this repository's line-assembly lane is the starter's, with a level", async () => {
  const churn = await loaded({ ...directorySource(root), defaultBranch: undefined });
  const shipped = await loaded(starter);
  for (const definition of [churn, shipped]) assert.ok(isLineAssembly(definition, "line-assembly"));

  const own = churn.lanes!["line-assembly"]!;
  const its = shipped.lanes!["line-assembly"]!;
  assert.equal(own.goal, its.goal);
  assert.equal(own.start, its.start);
  assert.deepEqual(own.stages, its.stages);
  assert.deepEqual(own.checks.definition, { ...its.checks.definition, level: "merge" });
  for (const path of prompts) assert.equal(readFileSync(`${root}/${path}`, "utf8"), files[path], path);
});

test("the guide's request holds the starter's goal, prompts and lane", async () => {
  const guide = readFileSync(`${root}/docs/ONBOARDING.md`, "utf8");
  const section = guide.split("### Adopt `line-assembly`")[1]!.split("\n## ")[0]!;
  const { goal } = (await loaded(starter)).lanes!["line-assembly"]!;
  assert.ok(section.includes(`Goal: ${goal}`));
  for (const path of prompts) assert.ok(section.includes(`\`${path}\`:\n\n\`\`\`markdown\n${files[path]}\`\`\``), path);

  const lane = files[".factory/factory.yaml"]!.split("\n    line-assembly:\n")[1]!.split("\nblueprint:\n")[0]!;
  const yaml = `line-assembly:\n${lane.trimEnd().replace(/^ {4}/gm, "")}\n`;
  assert.ok(section.includes(`\`\`\`yaml\n${yaml}\`\`\``));
});
