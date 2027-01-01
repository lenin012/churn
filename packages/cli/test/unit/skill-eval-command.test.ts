import assert from "node:assert/strict";
import { test } from "node:test";
import { dispatchSkillEval, parseSkillEvalArgs, previewSkillEval, renderSkillEvalPreview, runSkillEval, writeSkillEvalScenarios } from "../../src/skill-eval.ts";
import type { Scenario, resolveSkillEvalInput } from "../../src/skill-eval-input.ts";

test("dispatch validates before selecting exactly one phase", async (t) => {
  const names = ["CHURN_STATE_DIR", "CHURN_CONFIG_DIR", "HC_SESSION"] as const;
  const previous = names.map((name) => process.env[name]);
  t.after(() => names.forEach((name, index) => {
    const value = previous[index];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }));
  process.env.CHURN_STATE_DIR = "/tmp/skill-eval-test-state";
  process.env.CHURN_CONFIG_DIR = "/tmp/skill-eval-test-config";
  process.env.HC_SESSION = "skill-eval-test";
  const input = { candidate: { name: "sample" }, placement: "outside", recipients: [] } as unknown as Awaited<ReturnType<typeof resolveSkillEvalInput>>;
  const preview = { input, delivery: [], scenarios: undefined, trials: 0, reviews: 0 };
  const output: string[] = [], plans: string[] = [], calls: string[] = [];
  const boundaries = {
    print: (line: string) => output.push(line), planOutput: (line: string) => plans.push(line),
    preview: async () => { calls.push("preview"); return preview; },
    run: (async () => { calls.push("trials"); return {} as never; }) as typeof runSkillEval,
    write: (async (_args, options) => { calls.push("planner"); options?.print?.("Generated preview"); return "/scenarios"; }) as typeof writeSkillEvalScenarios,
  };
  await assert.rejects(dispatchSkillEval(["skill", "--repo", "repo", "--yes", "--write-scenarios"], boundaries));
  assert.deepEqual(calls, []);
  await dispatchSkillEval(["skill", "--repo", "repo", "--json"], boundaries);
  assert.match(JSON.parse(output.pop()!).preview, /No scenario set/);
  assert.deepEqual(calls, ["preview"]);
  await dispatchSkillEval(["skill", "--repo", "repo", "--write-scenarios", "--json"], boundaries);
  assert.equal(JSON.parse(output.pop()!).path, "/scenarios");
  assert.deepEqual(plans, ["Generated preview"]);
  await dispatchSkillEval(["skill", "--repo", "repo", "--yes"], boundaries);
  assert.deepEqual(calls, ["preview", "planner", "trials"]);
});

test("skill-eval parses defaults and its exact options", () => {
  assert.deepEqual(parseSkillEvalArgs(["skill", "--repo", "repo"]), {
    skill: "skill", repo: "repo", role: "implementer", scenarios: 3, repeats: 2,
    yes: false, json: false, writeScenarios: false,
  });
  assert.deepEqual(parseSkillEvalArgs(["--json", "--role=reviewer", "skill", "--repo=repo", "--scenarios", "4", "--repeats=5", "--yes"]), {
    skill: "skill", repo: "repo", role: "reviewer", scenarios: 4, repeats: 5,
    yes: true, json: true, writeScenarios: false,
  });
  assert.equal(parseSkillEvalArgs(["skill", "--repo", "repo", "--write-scenarios", "--scenarios", "2"]).writeScenarios, true);
  assert.equal(parseSkillEvalArgs(["skill", "--repo", "repo", "--yes", "--scenarios", "1"]).scenarios, 1);
});

test("generation runs one read-only planner and publishes only a valid requested set", async () => {
  const args = parseSkillEvalArgs(["skill", "--repo", "/repo", "--write-scenarios", "--scenarios", "2"]);
  const role = { name: "planner", permissions: { access: "write" } };
  const input = { repo: "/repo", factory: { definition: { id: "test", roles: { planner: role }, checks: {} } },
    candidate: { name: "sample", files: { "SKILL.md": "candidate text" } }, placement: "outside", recipients: [],
    role: { permissions: { access: "write" } } } as unknown as Awaited<ReturnType<typeof resolveSkillEvalInput>>;
  const preview = { input, delivery: [], scenarios: undefined, trials: 0, reviews: 0 };
  const data = { fit: { title: "Fit", brief: "Task", kind: "fits", checks: [] },
    control: { title: "Control", brief: "Other", kind: "control", checks: [] } };
  const scenarios = Object.entries(data).map(([id, row]) => ({ ...row, id, commit: "a".repeat(40), checks: {} })) as Scenario[];
  const output: string[] = [];
  let launches = 0;
  let saves = 0;
  const boundaries = {
    state: "/state", owner: () => {}, preview: async () => preview,
    commit: async () => "a".repeat(40), print: (line: string) => output.push(line),
    run: (async (options) => {
      launches++;
      assert.match(output[0]!, /one read-only planner run/);
      assert.equal(options.role.permissions.access, "read");
      assert.match(options.brief, /candidate text/);
      return options.consume({ result: "reported", summary: { outcome: "done", summary: JSON.stringify(data) } } as never, {} as never);
    }) as typeof import("../../src/isolated-role-run.ts").runIsolatedRole,
    save: async () => { saves++; return "/state/scenarios.json"; }, load: async () => scenarios,
  };
  assert.equal(await writeSkillEvalScenarios(args, boundaries), "/state/scenarios.json");
  assert.equal(launches, 1);
  assert.equal(saves, 1);
  assert.match(output[1]!, /fit: Fit/);
  assert.match(output[1]!, /Editable scenarios: \/state\/scenarios.json/);
  await assert.rejects(writeSkillEvalScenarios(args, { ...boundaries, preview: async () => ({ ...preview, scenarios }) }), /already exists/);
  await assert.rejects(writeSkillEvalScenarios({ ...args, scenarios: 3 }, boundaries), /requested count/);
  assert.equal(saves, 1);
});

test("skill-eval refuses malformed arguments and conflicting consent", () => {
  for (const args of [
    [], ["skill"], ["--repo", "repo"], ["skill", "extra", "--repo", "repo"],
    ["", "--repo", "repo"], ["skill", "--repo", ""], ["skill", "--repo", "repo", "--role", " "],
    ["skill", "--repo", "repo", "--unknown"], ["skill", "--repo", "repo", "--yes=true"],
    ["skill", "--repo", "repo", "--repo", "other"], ["skill", "--repo", "repo", "--yes", "--yes"],
    ["skill", "--repo", "repo", "--yes", "--write-scenarios"],
    ["skill", "--repo", "repo", "--write-scenarios", "--scenarios", "1"],
    ...["0", "-1", "1.5", "1e2", "", "9007199254740992"].flatMap((value) =>
      ["--scenarios", "--repeats"].map((flag) => ["skill", "--repo", "repo", flag, value])),
  ]) assert.throws(() => parseSkillEvalArgs(args), JSON.stringify(args));
});

test("preview presents delivery, every scenario and the exact trial and review counts", async () => {
  const skill = { name: "sample", files: { "SKILL.md": "Instructions" } };
  const role = { name: "implementer", harness: { type: "codex" }, skills: [skill], permissions: { access: "write" } };
  const input = { repo: "/repo", factory: { definition: { id: "test", roles: { implementer: role } } },
    candidate: skill, placement: "outside", recipients: ["implementer"], role } as unknown as Awaited<ReturnType<typeof resolveSkillEvalInput>>;
  const scenarios = [
    { id: "first", title: "First task", brief: "Do work", kind: "fits", commit: "a".repeat(40), checks: {} },
    { id: "control", title: "Control task", brief: "Other work", kind: "control", commit: "b".repeat(40), checks: {} },
  ] as Scenario[];
  const args = parseSkillEvalArgs(["skill", "--repo", "/repo", "--repeats", "3"]);
  let loads = 0;
  const boundaries = { state: "/state", resolve: async () => input, scenarios: async () => { loads++; return scenarios; } };
  const preview = await previewSkillEval(args, boundaries);
  assert.equal(loads, 1);
  assert.equal(preview.trials, 12);
  assert.equal(preview.reviews, 12);
  const output = renderSkillEvalPreview(preview);
  for (const text of ["file-path listing", "always carried", "on read", "first: First task (fits)",
    "control: Control task (control)", "Do work", "12 trials; 12 review opportunities"]) assert.ok(output.includes(text), text);
  role.permissions.access = "read";
  assert.equal((await previewSkillEval(args, boundaries)).reviews, 0);
  const absent = await previewSkillEval(args, { ...boundaries, scenarios: async () => undefined });
  assert.match(renderSkillEvalPreview(absent), /one read-only generation run/);
  assert.match(renderSkillEvalPreview(absent), /--write-scenarios/);
  await assert.rejects(previewSkillEval(args, { ...boundaries, scenarios: async () => { throw new Error("invalid shipped set"); } }), /invalid shipped set/);
});

test("consented evaluation preflights and runs only the printed opportunities", async () => {
  const args = parseSkillEvalArgs(["skill", "--repo", "/repo", "--yes", "--json", "--repeats", "2"]);
  const skill = { name: "sample", files: { "SKILL.md": "Instructions" } };
  const role = { name: "implementer", harness: { type: "codex" }, skills: [skill], permissions: { access: "write" } };
  const definition = { id: "test", roles: { implementer: role, reviewer: { kind: "review" } },
    stages: { review: { role: "reviewer", to: [{ outcomes: ["approve", "changes_requested"] }] } } };
  const input = { repo: "/repo", factory: { definition }, candidate: skill, placement: "outside", recipients: ["implementer"], role } as unknown as Awaited<ReturnType<typeof resolveSkillEvalInput>>;
  const scenarios = [{ id: "fit", title: "Fit", brief: "Task", kind: "fits", commit: "a".repeat(40), checks: {} }] as Scenario[];
  const preview = { input, delivery: [], scenarios, trials: 4, reviews: 4 };
  const output: string[] = [], plans: string[] = [];
  let launches = 0;
  let ledger: import("../../src/skill-eval-trials.ts").TrialLedger;
  const boundaries = {
    state: "/state", owner: () => {}, preview: async () => preview,
    card: async () => ({}) as Awaited<ReturnType<typeof import("../../src/list-price.ts").configuredCard>>,
    print: (line: string) => output.push(line), planOutput: (line: string) => plans.push(line),
    create: (_state: string, _repo: string, _skill: string, plan: import("../../src/skill-eval-trials.ts").TrialPlan) => {
      assert.match(plans[0]!, /4 trials; 4 review opportunities/);
      ledger = { version: 1, plan, entries: plan.trials.map(() => ({ trial: { status: "pending" }, review: { status: "pending" } })) };
      return "/ledger";
    },
    execute: async () => { launches++; }, read: () => ledger!,
    save: () => ({ textPath: "/assessment.txt", jsonPath: "/assessment.json" }),
  };
  await runSkillEval(args, boundaries);
  assert.equal(launches, 1);
  assert.equal(JSON.parse(output[0]!).ledgerPath, "/ledger");
  assert.equal(JSON.parse(output[0]!).jsonPath, "/assessment.json");
  assert.match(plans[0]!, /fit: Fit/);
  await assert.rejects(runSkillEval({ ...args, yes: false }, boundaries), /requires --yes/);
  await assert.rejects(runSkillEval(args, { ...boundaries, preview: async () => ({ ...preview, scenarios: undefined }) }), /scenario set/);
  await assert.rejects(runSkillEval(args, { ...boundaries, preview: async () => ({ ...preview, input: { ...input, recipients: [] } }) }), /cannot receive/);
  await assert.rejects(runSkillEval(args, { ...boundaries, preview: async () => ({ ...preview, input: { ...input, role: { ...input.role, harness: { ...input.role.harness, type: "pi" } } } }) }), /cannot receive/);
  await assert.rejects(runSkillEval(args, { ...boundaries, preview: async () => ({ ...preview, input: { ...input, factory: { ...input.factory, definition: { ...input.factory.definition, stages: {} } } } }) }), /reviewer/);
  const held = { ...input, factory: { ...input.factory, unswitched: { reviewer: "it has hooks" } } };
  await assert.rejects(runSkillEval(args, { ...boundaries, preview: async () => ({ ...preview, input: held }) }), /cannot run the role "reviewer" there: it has hooks/);
  const blocked = await previewSkillEval(args, { state: "/state", resolve: async () => held, scenarios: async () => scenarios });
  assert.match(renderSkillEvalPreview(blocked), /Review blocker: .*"reviewer" there: it has hooks/);
  assert.equal(launches, 1);
  const before = process.listeners("SIGINT");
  let aborted: boolean | undefined;
  await runSkillEval(args, { ...boundaries, execute: async ({ signal }) => {
    const added = process.listeners("SIGINT").filter((listener) => !before.includes(listener));
    assert.equal(added.length, 1);
    added[0]!("SIGINT");
    aborted = signal?.aborted;
  } });
  assert.equal(aborted, true);
  assert.deepEqual(process.listeners("SIGINT"), before);
  output.length = 0;
  await runSkillEval({ ...args, json: false }, boundaries);
  assert.match(output[0]!, /Trial records: \/ledger/);
  assert.match(output[0]!, /JSON assessment: \/assessment.json/);
});
