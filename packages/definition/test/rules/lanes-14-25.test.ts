// The rules lanes-20 to lanes-22 of docs/rules-catalogue.md: which blueprints, roles and lanes a definition may have.
// lanes-19 is proved by ../unit/layered-check-definition.test.ts, and the others by packages/cli/test/rules.
import assert from "node:assert/strict";
import test from "node:test";
import { definitionOf, load, type Files } from "../helpers.ts";

const stage = (worker: string, to: unknown, checks?: string[]) =>
  ({ worker, prompt: "Do it.", to, ...(checks && { "x-churn": { checks } }) });
const edge = (to: string, ...outcomes: string[]) => ({ stage: to, when: "So.", "x-churn": { outcomes } });
const blueprint = (stages: Record<string, unknown>, start = Object.keys(stages)[0]!) =>
  ({ worker: "foreman", start: { to: start }, stages });
const plain = blueprint({ work: stage("builder", "end") });

const worker = (role?: string, harness = "") =>
  `---\ndescription: A worker.\n${role ? `workerRole: ${role}\n` : ""}${harness}---\nDo what the brief says.\n`;
const onPi = "harness: { type: pi, model: fake/fake }\n";
const workers = {
  foreman: worker("foreman"), builder: worker("implement"), integration: worker("implement"), reviewer: worker("review"),
};

interface Declared {
  main?: object;
  lanes?: Record<string, { blueprint: object; checks?: object }>;
  checks?: object;
  layered?: boolean;
  merge?: object;
  roles?: Record<string, string>;
}

/** A factory of these parts. Its `factory.yaml` is JSON, which is YAML too. */
function factory({ main = plain, lanes, checks = {}, layered, merge, roles = workers }: Declared): Files {
  const goals = lanes && Object.fromEntries(Object.entries(lanes).map(([id, lane]) => [id, { goal: "Some work.", ...lane }]));
  return {
    ".factory/factory.yaml": JSON.stringify({
      schemaVersion: "0.2.0", name: "test", description: "A factory for tests.",
      codeForges: ["github"], repositories: [{ owner: "example", name: "test" }],
      workerDefaults: { harness: { type: "stub", model: "none" } },
      "x-churn": {
        id: "t", account: "personal", checks, ...(merge && { merge }), ...(goals && { lanes: goals }),
        ...(layered !== undefined && { layeredChecks: { enabled: layered } }),
      },
      blueprint: main,
    }),
    ...Object.fromEntries(Object.entries(roles).map(([name, text]) => [`.factory/workers/${name}/worker.md`, text])),
  };
}

const accepted = (declared: Declared) => definitionOf(factory(declared));

/** The definition is refused with this error at this place. */
async function refused(declared: Declared, path: string, message: RegExp) {
  const result = await load(factory(declared));
  assert.equal(result.ok, false);
  const found = result.problems.some((p) => p.level === "error" && p.path === path && message.test(p.message));
  assert.ok(found, `no ${message} at ${path}: ${JSON.stringify(result.problems, null, 2)}`);
}

/** The blueprint as that of the factory and as that of a lane, with the place where its problems are. */
const places = (declared: object): [Declared, string][] => [
  [{ main: declared }, "/blueprint"],
  [{ lanes: { docs: { blueprint: declared } } }, "/x-churn/lanes/docs/blueprint"],
];

const gate = { prompt: "Merge it?", outputs: "ship or redo.", "x-churn": { openOn: ["approve"], answers: ["ship", "redo"] } };
const land = { ...stage("foreman", "end"), "x-churn": { action: "merge" } };
/** Work, a review with these edges, and a merge stage. */
const merging = (to: unknown[], gated = true) => blueprint({
  work: stage("builder", "review"),
  review: { ...stage("reviewer", to), ...(gated && { gates: { look: gate } }) },
  land,
});
const answered = merging([edge("work", "changes_requested", "redo"), edge("land", "ship")]);
const onlyAnswers = /an edge into a merge stage accepts only this stage's gate answers/;

test("lanes-20 with the policy manual, which is the default, an edge of gate answers may lead into a merge stage", async () => {
  for (const [declared] of places(answered)) {
    for (const merge of [undefined, { policy: "manual" }]) {
      assert.equal((await accepted({ ...declared, merge })).merge.policy, "manual");
    }
  }
});

test("lanes-20 with the policy manual, no other outcome leads into a merge stage, and with auto it may", async () => {
  const cases: [what: string, blueprint: object, at: string][] = [
    ["an outcome of a stage without a gate", merging([edge("work", "changes_requested"), edge("land", "approve")], false),
      "/stages/review/to/1/stage"],
    ["an outcome beside a gate answer", merging([edge("work", "changes_requested", "redo"), edge("land", "ship", "skipped")]),
      "/stages/review/to/1/stage"],
    ["the plain end of a stage", blueprint({ work: stage("builder", "land"), land }), "/stages/work/to"],
  ];
  for (const [what, declared, at] of cases) {
    for (const [place, base] of places(declared)) {
      await refused({ ...place, merge: { policy: "manual" } }, base + at, onlyAnswers);
      assert.equal((await accepted({ ...place, merge: { policy: "auto" } })).merge.policy, "auto", what);
    }
  }
});

test("lanes-21 a factory has exactly one foreman", async () => {
  const { foreman, ...none } = workers;
  await refused({ roles: none }, "", /there must be exactly one foreman, found 0/);
  await refused({ roles: { ...workers, second: foreman } }, "", /there must be exactly one foreman, found 2/);
  assert.equal((await accepted({})).foreman, "foreman");
});

test("lanes-21 a curator, a lead and a driver may be declared, and no stage may use one", async () => {
  const marked = ["curator", "lead", "driver"];
  const roles = { ...workers, ...Object.fromEntries(marked.map((name) => [name, worker(undefined, onPi)])) };
  const { roles: declared } = await accepted({ roles });
  assert.deepEqual(marked.map((name) => declared[name]!.kind), marked);
  for (const name of marked) {
    for (const [place, base] of places(blueprint({ work: stage(name, "end") }))) {
      await refused({ ...place, roles }, `${base}/stages/work/worker`, new RegExp(`a stage may not use the ${name}`));
    }
  }
});

test("lanes-21 a stage runs each required check, the factory's or a lane's, and one that is not required may stay unrun", async () => {
  const running = blueprint({ work: stage("builder", "end", ["lint"]) });
  const lint = { lint: { run: "true" } };
  const optional = { lint: { run: "true", required: false } };
  const unrun = /required check "lint" is run by no stage/;
  await refused({ checks: lint }, "/x-churn/checks/lint", unrun);
  await refused({ lanes: { docs: { blueprint: plain, checks: lint } } }, "/x-churn/lanes/docs/checks/lint", unrun);
  await accepted({ checks: lint, main: running });
  await accepted({ lanes: { docs: { blueprint: running, checks: lint } } });
  await accepted({ checks: optional });
  await accepted({ lanes: { docs: { blueprint: plain, checks: optional } } });
});

/** A lane whose stages follow each other, each with one of these roles. */
const chain = (...roles: string[]) => ({
  blueprint: blueprint(Object.fromEntries(roles.map((role, i) => [`s${i}`, stage(role, i + 1 < roles.length ? `s${i + 1}` : "end")]))),
});

test("lanes-22 with layered checks, the lane integration is declared and only the role integration builds in it", async () => {
  const at = "/x-churn/lanes/integration/blueprint";
  const notBuilt = /the lane `integration` is not built by the role `integration`/;
  await refused({ layered: true }, "/x-churn/lanes", /there is no lane `integration`/);
  await refused({ layered: true, lanes: { docs: chain("integration") } }, "/x-churn/lanes", /there is no lane `integration`/);
  await refused({ layered: true, lanes: { integration: chain("reviewer") } }, at, notBuilt);
  for (const roles of [["builder"], ["integration", "builder"], ["builder", "integration"]]) {
    await refused({ layered: true, lanes: { integration: chain(...roles) } }, at, notBuilt);
  }
});

test("lanes-22 one or more build stages of the role integration will do, beside other stages, and without layered checks no lane is needed", async () => {
  for (const roles of [["integration"], ["integration", "integration"], ["integration", "reviewer"]]) {
    const { lanes } = await accepted({ layered: true, lanes: { integration: chain(...roles) } });
    assert.deepEqual(Object.values(lanes!.integration!.stages).map(({ role }) => role), roles);
  }
  await accepted({ layered: false });
  await accepted({ lanes: { integration: chain("builder") } });
});
