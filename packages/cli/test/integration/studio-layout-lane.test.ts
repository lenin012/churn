// A lane's own checks are told of their order's evidence, and no other check is (ADR 0083). Then the lane
// `studio-layout`, with and without its render, and a stand-in for its capture. The real hc, wt and git, a fake model,
// and stub workers.
import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, finished, git, hc, HOME, makeRepo, PROJECT_STATE_DIR, repo, root, started,
  TEST_LIMIT_MS, until, worker,
} from "../env.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Lane } from "@churn/contracts";
import { directorySource, loadDefinition } from "@churn/definition";
import { addInput, createOrder, createRequest, type Db, finishRequest, openDb, settleEvent } from "../../src/db.ts";
import type { OrderDraft } from "../../src/draft.ts";
import { agentDir } from "../../src/pi.ts";
import { pathsForNew } from "../../src/state.ts";
import { fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { mergeRow, orderState, pending, waking } from "../wait-state.ts";

// What the caller's environment says must reach no check.
process.env.CHURN_EVIDENCE = "/inherited/evidence";
process.env.CHURN_PLAN = "/inherited/plan";

const ledger = join(root, "ledger");
const failing = join(root, "fail-late");
const note = (check: string) =>
  `echo ${check} $(basename "$PWD") "\${CHURN_EVIDENCE-unset}" "\${CHURN_PLAN-unset}" >> ${ledger}`;
const run = (command: string) => JSON.stringify(command);
const failingFixed = join(root, "fail-fixed");

const source = fileURLToPath(new URL("../../../..", import.meta.url));
const real = (file: string) => readFileSync(join(source, file), "utf8");

// Asking wt for the default branch would write to this repository's git config.
const live = await loadDefinition({ ...directorySource(source), defaultBranch: undefined });
assert.deepEqual(live.problems, []);
assert.ok(live.ok);
const design = live.definition.lanes!["studio-layout"]!.checks.design!.run;

const stages = ["plan", "implement", "render", "review"];

/**
 * The lane `studio-layout`, with or without its render. It is not read from `.factory/`: both routes must run on either
 * side of the edit that takes the render out of this repository's lane.
 */
function studioLane(render: boolean): string {
  const prompt = (stage: string) => `{ file: stages/layout-${stage}.md }`;
  const rendering = `          render:
            worker: layout-renderer
            prompt: ${prompt("render")}
            x-churn: { checks: [design] }
            to: review
`;
  return `    studio-layout:
      goal: Change the look of Studio.
      checks:
        design: { run: ${run(design)}, level: merge, timeoutMinutes: 5 }
      blueprint:
        worker: foreman
        start: { to: plan }
        stages:
          plan:
            worker: planner
            prompt: ${prompt("plan")}
            to: implement
          implement:
            worker: implementer
            prompt: ${prompt("implement")}
            x-churn: { checks: [typecheck, unit${render ? "" : ", design"}] }
            to: ${render ? "render" : "review"}
${render ? rendering : ""}          review:
            worker: reviewer
            prompt: ${prompt("review")}
            gates:
              owner-look:
                when: The review approved the change.
                prompt: Look at each changed screen. Land this change?
                outputs: "'merge' to land it, or 'revise' with what to change."
                x-churn: { openOn: [approve], answers: [merge, revise] }
            to:
              - stage: implement
                when: The review asked for changes, or the owner answered 'revise'.
                x-churn: { outcomes: [changes_requested, revise] }
              - stage: merge
                when: The owner answered 'merge'.
                x-churn: { outcomes: [merge] }
          merge:
            worker: foreman
            prompt: Merge the approved branch into main and remove its worktree.
            x-churn: { action: merge }
            to: end
`;
}

/**
 * The factory-wide `fixed`, `typecheck` and `unit`; `design`, which needs evidence, and `late` of `ui`; `smoke` of the
 * sibling `other`; and `studio-layout` with its render.
 */
function factory(smoke = "smoke"): Record<string, string> {
  const lanes = `  lanes:
    ui:
      goal: Change the screens.
      checks:
        design: { run: ${run(`${note("design")}; test -e "$CHURN_EVIDENCE/ok"`)} }
        late: { run: ${run(`test ! -e ${failing}`)}, required: false }
      blueprint:
        worker: foreman
        start: { to: plan }
        stages:
          plan: { worker: planner, prompt: Plan., to: build }
          build: { worker: writer, prompt: Build., x-churn: { checks: [fixed, design] }, to: end }
    other:
      goal: Change something else.
      checks:
        smoke: { run: ${run(note(smoke))} }
      blueprint:
        worker: foreman
        start: { to: repair }
        stages:
          repair: { worker: writer, prompt: Repair., x-churn: { checks: [smoke] }, to: end }
`;
  const files = foremanFactory();
  const fixed = `fixed: { run: ${run(`${note("fixed")}; test ! -e ${failingFixed}`)} }\n    typecheck: { run: "true" }\n    unit: { run: "true" }`;
  const yaml = files[".factory/factory.yaml"]!
    .replace(/fixed: \{ run: .*\}/, () => fixed)
    .replace("checks: [fixed]", "checks: [fixed, typecheck, unit]")
    .replace("\nblueprint:\n", () => `\n${lanes}${studioLane(true)}blueprint:\n`);
  return {
    ...files,
    ".factory/factory.yaml": yaml,
    ...Object.fromEntries(stages.map((stage) => [`.factory/stages/layout-${stage}.md`, `Do the ${stage} stage.\n`])),
    ".factory/workers/writer/worker.md": worker("custom"),
    ".factory/workers/layout-renderer/worker.md": worker("custom"),
    ".factory/workers/reviewer/worker.md": worker("review"),
  };
}

makeRepo({
  ...factory(),
  "herdr-app/test/check-layout.mjs": real("herdr-app/test/check-layout.mjs"),
  "herdr-app/test/studio-ui.test.js": 'require("node:test").test("the views", () => {});\n',
  "mockups/home.png": "a mockup\n",
  "src/a.ts": "export const answer = 42;\n",
});

const signIn = join(root, "sign-in");
mkdirSync(signIn);
writeFileSync(join(signIn, "auth.json"), "{}");

const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
copyFileSync(
  join(CHURN_STATE_DIR!, "pi-agent/models.json"),
  join(agentDir(CHURN_STATE_DIR!, join(signIn, "auth.json")), "models.json"),
);
writeFileSync(
  join(CHURN_CONFIG_DIR!, "config.yaml"),
  `side: personal\naccounts: { personal: { piSignInDir: ${signIn} } }\n` +
    `factories: [{ path: ${repo} }]\ntrees: [{ path: ${root}, accounts: [personal] }]\n`,
);

const options = { timeout: TEST_LIMIT_MS };

function using<T>(use: (db: Db) => T): T {
  const path = pathsForNew(repo, "t").db;
  mkdirSync(dirname(path), { recursive: true });
  const db = openDb(path);
  try {
    return use(db);
  } finally {
    db.close();
  }
}

function order(slug: string, lane?: string) {
  using((db) => createOrder(db, { factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h", lane }));
}

const evidence = (slug: string) => join(PROJECT_STATE_DIR, "orders", slug, "evidence");
const approve = (slug: string) => {
  mkdirSync(evidence(slug), { recursive: true });
  writeFileSync(join(evidence(slug), "ok"), "");
};

/** Runs one worker of the order to its end, and returns its run directory. */
async function work(slug: string, role: string) {
  const { terminal, runDir } = started(role, slug, `write ${slug}-${role} yes\nsay Did it.\\nOUTCOME: done`);
  await finished(terminal);
  await hc.rm(terminal);
  await until(() => !pending(`t/${slug}`) && !waking(`t/${slug}`), `${slug} to pass`);
  return runDir;
}

async function merge(slug: string) {
  const result = churn(["merge", `t/${slug}`]);
  assert.equal(result.status, 0, result.stderr);
  await until(
    () => orderState(`t/${slug}`) !== "open" && !mergeRow(`t/${slug}`) && !waking(`t/${slug}`),
    `the merge of ${slug}`,
  );
  return orderState(`t/${slug}`);
}

/** The checks that told of themselves since the last call: name, evidence directory, plan. */
function ran(slug: string): string[][] {
  const lines = readFileSync(ledger, "utf8").trim().split("\n").map((line) => line.split(" "));
  rmSync(ledger);
  return lines.map(([name, worktree, ...told]) => {
    assert.equal(worktree, `repo.churn-${slug}`);
    return [name!, ...told];
  });
}

const unset = ["unset", "unset"];

test("a lane's own check sees its own order's evidence, at the station and at the landing", options, async () => {
  for (const slug of ["first", "second"]) {
    order(slug, "ui");
    approve(slug);
  }
  const plan = join(await work("first", "planner"), "attempt-result.json");
  rmSync(ledger, { force: true });
  await work("first", "writer");
  assert.deepEqual(ran("first"), [["fixed", ...unset], ["design", evidence("first"), plan]]);
  await work("second", "writer");
  assert.deepEqual(ran("second"), [["fixed", ...unset], ["design", evidence("second"), "unset"]]);

  assert.equal(await merge("first"), "merged");
  assert.deepEqual(ran("first"), [["fixed", ...unset], ["design", evidence("first"), plan]]);
  assert.equal(await merge("second"), "merged");
  assert.deepEqual(ran("second"), [["fixed", ...unset], ["design", evidence("second"), "unset"]]);
});

test("an order without a lane sees neither variable", options, async () => {
  order("plain");
  await work("plain", "implementer");
  assert.deepEqual(ran("plain"), [["fixed", ...unset]]);
  // The rebase makes a new commit, so the station's pass does not count at the landing.
  writeFileSync(join(repo, "moved.txt"), "moved\n");
  git(repo, "add", "moved.txt");
  git(repo, "commit", "-q", "-m", "main moves");
  assert.equal(await merge("plain"), "merged");
  assert.deepEqual(ran("plain"), [["fixed", ...unset]]);
});

test("evidence removed after a pass on the same commit fails the next run, and other passes are reused", options,
  async () => {
    order("removed", "ui");
    approve("removed");
    await work("removed", "writer");
    ran("removed");
    const told = [["design", evidence("removed"), "unset"]];

    writeFileSync(failing, "");
    assert.equal(await merge("removed"), "blocked");
    assert.deepEqual(ran("removed"), [["fixed", ...unset], ...told]);
    rmSync(failing);

    rmSync(join(evidence("removed"), "ok"));
    assert.equal(await merge("removed"), "blocked");
    assert.deepEqual(ran("removed"), told);

    approve("removed");
    assert.equal(await merge("removed"), "merged");
    assert.deepEqual(ran("removed"), told);
  });

test("a stage's brief names the evidence directory", options, async () => {
  let asked = 0;
  model.scripts.briefed = () =>
    ++asked === 1
      ? [["add_task", { role: "planner", brief: "# Plan\n\nstub:\nsay Planned.\\nOUTCOME: done\n" }], ["start_attempt", { task: 1 }]]
      : [];
  order("briefed", "ui");
  assert.equal(churn(["wake", "t/briefed"]).status, 0);
  await until(() => asked >= 2 && !waking("t/briefed"), "the end of the plan");
  const runDir = using((db) => db.prepare("SELECT run_dir FROM attempts WHERE order_id = 't/briefed'").get()!.run_dir) as string;
  assert.ok(readFileSync(join(runDir, "brief.md"), "utf8").includes(`Evidence directory: ${evidence("briefed")}`));
});

test("a sibling lane's changed check sees neither variable", options, async () => {
  order("changes", "ui");
  approve("changes");
  await work("changes", "writer");
  ran("changes");
  const worktree = `${repo}.churn-changes`;
  writeFileSync(join(worktree, ".factory/factory.yaml"), factory("smoke2")[".factory/factory.yaml"]!);
  git(worktree, "commit", "-q", "-am", "another smoke");

  assert.equal(await merge("changes"), "merged");
  assert.deepEqual(ran("changes"), [
    ["fixed", ...unset],
    ["design", evidence("changes"), "unset"],
    ["smoke2", ...unset],
  ]);
});

/** The exact route of `studio-layout`: with a `render` stage, or without one. */
function assertStudioRoute({ start, stages }: Lane) {
  const render = "render" in stages;
  assert.equal(start, "plan");
  assert.deepEqual(
    Object.values(stages).map(({ name, role, checks, to }) =>
      [name, role, checks, to.map((edge) => [edge.to, edge.outcomes])]),
    [
      ["plan", "planner", [], [["implement", ["done"]]]],
      ["implement", "implementer", render ? ["typecheck", "unit"] : ["typecheck", "unit", "design"],
        [[render ? "render" : "review", ["done"]]]],
      ...(render ? [["render", "layout-renderer", ["design"], [["review", ["done"]]]]] : []),
      ["review", "reviewer", [], [["implement", ["changes_requested", "revise"]], ["merge", ["merge"]]]],
      ["merge", "foreman", [], [["end", ["done"]]]],
    ],
  );
  const { name, openOn, answers } = stages.review!.gate!;
  assert.deepEqual([name, openOn, answers], ["owner-look", ["approve"], ["merge", "revise"]]);
}

test("this repository declares its lanes beside its own blueprint", () => {
  const { lanes, stages, checks } = live.definition;
  assert.deepEqual(Object.keys(lanes!), ["build", "architecture", "integration", "studio-layout", "rules-testing"]);
  const lane = lanes!["studio-layout"]!;
  assertStudioRoute(lane);
  // The layout check tells the route by these two prompts.
  const prompt = (stage: string) => existsSync(join(source, `.factory/stages/layout-${stage}.md`));
  assert.ok(prompt("review"));
  assert.equal(prompt("render"), "render" in lane.stages);
  assert.deepEqual(Object.keys(lane.checks), [...Object.keys(checks), "design"]);
  assert.deepEqual(Object.keys(stages), ["plan", "implement", "spike", "review", "finish", "merge"]);
});

const draft: OrderDraft = {
  lane: "other",
  lane_reason: "It is something else.",
  title: "Move the button",
  kind: "fix",
  need: "The button is in the wrong place.",
  evidence: [{ claim: "The answer is 42.", file: "src/a.ts", quote: "export const answer = 42;" }],
  outcome: [{ id: "o1", text: "The button moved." }],
  acceptance: [{ outcome: "o1", check: "inspect", where: "herdr-app", shows: "the button" }],
  scope: { change: ["herdr-app"], add: [], leave: [] },
  decisions: { follows: [], needs_adr: null },
  assumptions: [],
  decided: [],
};

const rows = (sql: string, ...values: string[]) =>
  using((db) => db.prepare(sql).all(...values).map((row) => ({ ...row }) as Record<string, any>));
const codes = (slug: string) =>
  rows("SELECT code FROM owner_gates WHERE order_id = ? ORDER BY rowid", `t/${slug}`).map((row) => row.code as string);
const attemptsOf = (slug: string) =>
  rows("SELECT attempt_id, run_dir FROM attempts WHERE order_id = ? ORDER BY rowid", `t/${slug}`);
const rolesOf = (slug: string) => attemptsOf(slug).map((attempt) => (attempt.attempt_id as string).split("/")[1]);
const gate = (slug: string, count: number) =>
  until(() => codes(slug).length === count && !waking(`t/${slug}`), `owner gate ${count} of ${slug}`);

const screenshot = (slug: string) => join(evidence(slug), "home.png");
const png = (body: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(body)]);

/** In place of `shots.sh`: writes the planned screen, and records it as the capture does. */
function capture(slug: string, shot: number) {
  const worktree = `${repo}.churn-${slug}`;
  const plan = join(attemptsOf(slug)[0]!.run_dir, "attempt-result.json");
  mkdirSync(evidence(slug), { recursive: true });
  writeFileSync(screenshot(slug), png(`shot ${shot}`));
  execFileSync(process.execPath, [join(worktree, "herdr-app/test/check-layout.mjs"), "record", plan, evidence(slug)], {
    cwd: worktree, stdio: "pipe",
  });
}

/**
 * The foreman takes the lane's route; the reviewer gives these verdicts in turn. With `rerender`, a failed merge gets a
 * new render, after which the foreman does nothing until the owner says something. Without `render`, the review follows
 * the implementation.
 */
function script(slug: string, verdicts: string[], { rerender = false, render = true } = {}) {
  let failed = false;
  let tasks = 0;
  let shots = 0;
  const start = (role: string, lines: string): [string, object][] => [
    ["add_task", { role, brief: `# ${role}\n\nstub:\n${lines}\n` }],
    ["start_attempt", { task: ++tasks }],
  ];
  const implement = () =>
    start("implementer", `write herdr-app/mods/${slug}-${tasks}.js const screen = ${tasks};\nsay Built.\\nOUTCOME: done`);
  const review = () => start("reviewer", `say Seen.\\nOUTCOME: ${verdicts.shift()}`);
  model.scripts[slug] = (prompt) => {
    if (prompt.includes("a new work order")) {
      return start("planner", "say The plan.\\n```screens\\nhome = mockups/home.png\\n```\\nOUTCOME: done");
    }
    if (prompt.includes('the owner answered "revise"')) return implement();
    if (prompt.includes("(planner) ended.") || prompt.includes("(reviewer) ended.")) return implement();
    if (!render) return prompt.includes("(implementer) ended.") ? review() : [];
    const remerge = rerender && prompt.includes("the merge failed:");
    failed ||= remerge;
    if (prompt.includes("(implementer) ended.") || remerge) {
      capture(slug, ++shots);
      return start("layout-renderer", "say Captured.\\nOUTCOME: done");
    }
    if (failed ? prompt.includes("the owner says:") : prompt.includes("(layout-renderer) ended.")) return review();
    return [];
  };
}

function say(slug: string, text: string) {
  const file = join(root, "reply.txt");
  writeFileSync(file, text);
  return churn(["say", `t/${slug}`, "--text-file", file]);
}

test("a render after a landing on stale evidence needs a new review and a new look", options, async () => {
  const slug = "stale";
  script(slug, ["approve", "approve"], { rerender: true });
  order(slug, "studio-layout");
  assert.equal(churn(["wake", `t/${slug}`]).status, 0);
  await gate(slug, 1);
  const [old] = codes(slug);
  // Without the wake that would go on by itself.
  using((db) => settleEvent(db, addInput(db, `t/${slug}`, `merge ${old}`)));

  writeFileSync(join(repo, "herdr-app/elsewhere.txt"), "moved\n");
  git(repo, "add", "herdr-app/elsewhere.txt");
  git(repo, "commit", "-q", "-m", "another change of herdr-app");
  assert.equal(await merge(slug), "blocked");
  const [failure] = rows("SELECT payload FROM events WHERE order_id = ? AND kind = 'merge_failed'", `t/${slug}`);
  assert.deepEqual(JSON.parse(failure!.payload).checks.map((check: { name: string }) => check.name), ["design"]);

  // The render committed nothing, and the foreman did nothing after it.
  assert.deepEqual(rolesOf(slug), ["planner", "implementer", "layout-renderer", "reviewer", "layout-renderer"]);
  const [render] = rows("SELECT base_commit, head_commit FROM attempts WHERE order_id = ? ORDER BY rowid DESC", `t/${slug}`);
  assert.equal(render!.head_commit, render!.base_commit);
  assert.match(rows("SELECT reason FROM orders WHERE slug = ?", slug)[0]!.reason, /^foreman took no action/);
  assert.match(model.prompts[slug]!.at(-1)!, /^Review: the latest one approved, but it does not count, .* needs a new review/m);
  assert.equal(codes(slug).length, 1);

  assert.equal(say(slug, "Go on.").status, 0);
  await gate(slug, 2);
  assert.equal(rolesOf(slug).at(-1), "reviewer");
  const code = codes(slug)[1]!;
  assert.notEqual(code, old);
  using((db) => settleEvent(db, addInput(db, `t/${slug}`, `merge ${code}`)));
  assert.equal(await merge(slug), "merged");
});

test("the lane runs from a hand-in to the owner's look, and lands only what the owner approved", options, async () => {
  const slug = "move-the-button";
  script(slug, ["changes_requested", "approve", "approve"]);
  const id = using((db) => {
    const id = createRequest(db, { repo, text: "move the button" });
    finishRequest(db, id, { kind: "order", order: draft });
    return id;
  });
  const handed = churn(["curate", "hand-in", id, "--lane", "studio-layout"]);
  assert.equal(handed.status, 0, handed.stderr);
  assert.deepEqual(rows("SELECT slug, lane FROM orders WHERE order_id = ?", `t/${slug}`), [{ slug, lane: "studio-layout" }]);

  await gate(slug, 1);
  const round = ["implementer", "layout-renderer", "reviewer"];
  assert.deepEqual(rolesOf(slug), ["planner", ...round, ...round]);
  assert.equal(orderState(`t/${slug}`), "blocked");

  const [old] = codes(slug);
  assert.equal(say(slug, `revise ${old}\nMove it left.`).status, 0);
  await gate(slug, 2);
  assert.deepEqual(rolesOf(slug), ["planner", ...round, ...round, ...round]);
  const code = codes(slug)[1]!;
  assert.notEqual(code, old);
  assert.equal(say(slug, `merge ${old}`).status, 1);

  const target = git(repo, "rev-parse", "main");
  const early = churn(["merge", `t/${slug}`]);
  assert.equal(early.status, 1, early.stdout);
  assert.match(early.stderr, /owner gate/);

  // Without the wake that would go on by itself.
  using((db) => settleEvent(db, addInput(db, `t/${slug}`, `merge ${code}`)));
  const shot = readFileSync(screenshot(slug));
  rmSync(screenshot(slug));
  assert.equal(await merge(slug), "blocked");
  assert.equal(git(repo, "rev-parse", "main"), target);
  writeFileSync(screenshot(slug), shot);

  writeFileSync(failingFixed, "");
  assert.equal(await merge(slug), "blocked");
  assert.equal(git(repo, "rev-parse", "main"), target);
  rmSync(failingFixed);

  assert.equal(await merge(slug), "merged");
  const landed = git(repo, "rev-parse", "main");
  assert.notEqual(landed, target);
  // `design` is `studio-layout:design`, under the plain name that its own lane gives it.
  assert.deepEqual(
    rows("SELECT name, passed FROM proofs WHERE order_id = ? AND commit_sha = ? ORDER BY name", `t/${slug}`, landed),
    ["design", "fixed", "typecheck", "unit"].map((name) => ({ name, passed: 1 })),
  );
});

// Last: it takes the render out of the lane on `main`.
test("without a render, the owner looks after the review, and only an approved change lands", options, async () => {
  const file = join(repo, ".factory/factory.yaml");
  const before = readFileSync(file, "utf8");
  const after = before.replace(studioLane(true), () => studioLane(false));
  assert.notEqual(after, before);
  writeFileSync(file, after);
  git(repo, "rm", "-q", ".factory/stages/layout-render.md");
  git(repo, "commit", "-q", "-am", "no render");
  const loaded = await loadDefinition({ ...directorySource(repo), defaultBranch: undefined });
  assert.deepEqual(loaded.problems, []);
  assert.ok(loaded.ok);
  assertStudioRoute(loaded.definition.lanes!["studio-layout"]!);

  const slug = "renderless";
  const manifest = join(evidence(slug), "manifest.json");
  script(slug, ["approve", "approve"], { render: false });
  order(slug, "studio-layout");
  assert.equal(churn(["wake", `t/${slug}`]).status, 0);
  await gate(slug, 1);
  const round = ["implementer", "reviewer"];
  assert.deepEqual(rolesOf(slug), ["planner", ...round]);
  assert.equal(existsSync(manifest), false);
  const [old] = codes(slug);
  const reason = rows("SELECT reason FROM orders WHERE slug = ?", slug)[0]!.reason as string;
  for (const part of ["No evidence was recorded.", `\n  merge ${old}\n`, `\n  revise ${old} `]) {
    assert.ok(reason.includes(part), `${part} in:\n${reason}`);
  }

  assert.equal(say(slug, `revise ${old}\nMove it left.`).status, 0);
  await gate(slug, 2);
  assert.deepEqual(rolesOf(slug), ["planner", ...round, ...round]);
  const code = codes(slug)[1]!;
  assert.notEqual(code, old);
  const target = git(repo, "rev-parse", "main");
  assert.equal(say(slug, `merge ${old}`).status, 1);
  assert.equal(git(repo, "rev-parse", "main"), target);

  // Without the wake that would go on by itself.
  using((db) => settleEvent(db, addInput(db, `t/${slug}`, `merge ${code}`)));
  writeFileSync(failingFixed, "");
  assert.equal(await merge(slug), "blocked");
  assert.equal(git(repo, "rev-parse", "main"), target);
  rmSync(failingFixed);

  assert.equal(await merge(slug), "merged");
  const landed = git(repo, "rev-parse", "main");
  assert.notEqual(landed, target);
  assert.deepEqual(
    rows("SELECT name, passed FROM proofs WHERE order_id = ? AND commit_sha = ? ORDER BY name", `t/${slug}`, landed),
    ["design", "fixed", "typecheck", "unit"].map((name) => ({ name, passed: 1 })),
  );
  assert.deepEqual(rolesOf(slug), ["planner", ...round, ...round]);
  assert.equal(existsSync(manifest), false);
});
