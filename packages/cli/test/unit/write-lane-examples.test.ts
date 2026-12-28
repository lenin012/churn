// The guide's worked lanes, loaded with only what the guide shows or says that they use.
import assert from "node:assert/strict";
import { test } from "node:test";
import { laneDefinition, loadDefinition } from "@churn/definition";
import { laneGuide } from "../../src/lane-authoring.ts";

type Files = Record<string, string>;
const factory = ".factory/factory.yaml";
const renderer = ".factory/workers/ui-renderer/worker.md";

const role = (kind: string) => `---\ndescription: Works.\nworkerRole: ${kind}\n---\nWork.\n`;
// The shared prerequisites that the guide names under "Examples", with the check `typecheck` below.
const shared: Files = {
  ".factory/workers/foreman/worker.md": role("foreman"),
  ".factory/workers/planner/worker.md": role("spec"),
  ".factory/workers/implementer/worker.md": role("implement"),
  ".factory/workers/reviewer/worker.md": role("review"),
  ".factory/stages/plan.md": "Plan.\n",
  ".factory/stages/review.md": "Review.\n",
};
// It ends inside `x-churn`, where the lanes of an example go.
const enclosing = `schemaVersion: "0.2.0"
name: example
repositories: [{ owner: example, name: web }]
workerDefaults: { harness: { type: claude-code, model: sonnet } }
blueprint:
  worker: foreman
  start: { to: work }
  stages:
    work: { worker: implementer, prompt: Work., x-churn: { checks: [typecheck] }, to: end }
x-churn:
  id: example
  account: personal
  checks: { typecheck: { run: "true" } }
`;

/** Each worked lane with the files that its own section shows. */
const examples = laneGuide().split(/^#{2,3} /m).flatMap((section) =>
  [...section.matchAll(/^```yaml\nx-churn:\n(  lanes:\n[\s\S]*?)^```$/gm)].map(([, lanes]) => {
    const shown = [...section.matchAll(/^`(\.factory\/[^`\n]+)`:\n\n(`{3,})\w*\n([\s\S]*?)^\2$/gm)];
    const files: Files = {
      ...shared,
      ...Object.fromEntries(shown.map(([, path, , text]) => [path, text!])),
      [factory]: enclosing + lanes,
    };
    return { id: /^    ([a-z][a-z0-9-]*):$/m.exec(lanes!)![1]!, files };
  }),
);
const example = (id: string) => examples.find((found) => found.id === id)!;

const load = (files: Files) => loadDefinition({
  list: async (directory) => Object.keys(files).filter((path) => path.startsWith(`${directory}/`)),
  read: async (path) => files[path],
});

async function loaded(files: Files) {
  const result = await load(files);
  assert.deepEqual(result.problems, []);
  assert.ok(result.ok);
  return result.definition;
}

/** The example's factory with the one occurrence of `from` replaced. */
function changed(files: Files, from: string, to: string): Files {
  assert.equal(files[factory]!.split(from).length, 2, `"${from}" must occur once`);
  return { ...files, [factory]: files[factory]!.replace(from, to) };
}

async function rejects(files: Files, path: string, message: string) {
  const result = await load(files);
  assert.equal(result.ok, false);
  assert.deepEqual(result.problems, [{ level: "error", file: "factory.yaml", path, message }]);
}

test("the guide has both worked lanes, and each loads", async () => {
  assert.deepEqual(examples.map(({ id }) => id), ["docs", "web-ui"]);
  for (const { id, files } of examples) assert.deepEqual(Object.keys((await loaded(files)).lanes!), [id]);
});

for (const [id, stage] of [["docs", "write"], ["web-ui", "implement"]] as const) {
  const at = `/x-churn/lanes/${id}/blueprint/stages/${stage}`;

  test(`${id}: an undeclared role is rejected`, async () => {
    const files = changed(example(id).files, "worker: implementer\n            inputs", "worker: missing\n            inputs");
    await rejects(files, `${at}/worker`, "workers/missing/worker.md does not exist");
  });

  test(`${id}: an undeclared check is rejected`, async () => {
    const files = changed(example(id).files, "              checks: [typecheck", "              checks: [missing");
    await rejects(files, `${at}/x-churn/checks/0`, 'check "missing" is not declared');
  });
}

test("the web UI lane needs the renderer that the guide shows", async () => {
  const { [renderer]: shown, ...files } = example("web-ui").files;
  assert.ok(shown);
  const at = "/x-churn/lanes/web-ui/blueprint/stages/render/worker";
  await rejects(files, at, "workers/ui-renderer/worker.md does not exist");
});

test("the web UI lane renders before each review, and its renderer has one command", async () => {
  const { stages, roles } = laneDefinition(await loaded(example("web-ui").files), "web-ui");
  assert.deepEqual(Object.values(stages).map(({ name, to }) => [name, to.map((edge) => [edge.to, edge.outcomes])]), [
    ["plan", [["implement", ["done"]]]],
    ["implement", [["render", ["done"]]]],
    ["render", [["review", ["done"]]]],
    ["review", [["implement", ["changes_requested", "revise"]], ["merge", ["merge"]]]],
    ["merge", [["end", ["done"]]]],
  ]);
  assert.deepEqual(roles["ui-renderer"]!.permissions, {
    access: "read", unlisted: "deny", allow: ["Read", "Grep", "Glob", "Bash(node scripts/capture-ui.mjs *)"], deny: [],
  });
});
