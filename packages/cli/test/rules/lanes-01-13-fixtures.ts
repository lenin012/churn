// For the rules lanes-01 to lanes-13: the work order of `landing-16-30-fixtures.ts` in a factory whose lanes a test
// chooses. It also keeps what a check and a foreman were told, and lets the foreman use its real tools. Nothing starts.
import { type Changes, factoryFile, factoryYaml, foreman, landing } from "./landing-16-30-fixtures.ts";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import type { TestContext } from "node:test";
import type { CheckSpec } from "@churn/contracts";
import type { ForemanContext } from "../../src/foreman.ts";

/** The environment of each shell of a check, in turn. */
const shells: Record<string, string | undefined>[] = [];
/** What each foreman was given. */
const asked: { context: ForemanContext; prompt: string }[] = [];

/** An hc without terminals, which says that it made each one that it is asked for. */
function hcChild() {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} });
  const calls = createInterface({ input: child.stdin });
  calls.on("line", (line) => {
    const { id, method } = JSON.parse(line);
    const result = { "terminal.list": { terminals: [] }, "terminal.run": { address: "t1" } }[method as string];
    if (!result) throw new Error(`a rules test would have asked hc for ${method}`);
    child.stdout.write(`${JSON.stringify({ id, result })}\n`);
  });
  calls.on("close", () => child.stdout.end());
  return child;
}

// Over the stand-ins of the two fixtures below this one, which still refuse all that they do not know.
const { spawn } = childProcess as unknown as { spawn: (...args: any[]) => unknown };
Object.assign(childProcess, {
  spawn(file: string, args: string[], options: any) {
    if (file === "hc") return hcChild();
    if (file === "sh") shells.push(options.env);
    if (file === "pi") asked.push({ context: JSON.parse(options.env.CHURN_FOREMAN), prompt: args.at(-1)! });
    return spawn(file, args, options);
  },
});
syncBuiltinESMExports();

const { createRequest, finishRequest, pendingOwnerGate } = await import("../../src/db.ts");
const { default: foremanTools } = await import("../../src/foreman.ts");

type Checks = Record<string, Partial<CheckSpec>>;
interface Factory extends NonNullable<Parameters<typeof factoryYaml>[0]> {
  /** Beside `integration` and `ui` of the other fixture. `undefined` removes a lane, and `null` all of them. */
  lanes?: Record<string, object | undefined> | null;
}

const stage = (worker: string, prompt: string, to: unknown, checks: string[] = []) =>
  ({ worker, prompt, to, "x-churn": { checks } });
const edge = (to: string, outcome: string) => ({ stage: to, when: "So.", "x-churn": { outcomes: [outcome] } });
const review = (back: string, next: string) =>
  stage("reviewer", "Review it.", [edge(back, "changes_requested"), edge(next, "approve")]);
const lane = (goal: string, start: string, stages: object, checks?: Checks) => ({
  goal,
  // The command of a check is its name, as in the other fixture.
  checks: checks &&
    Object.fromEntries(Object.entries(checks).map(([name, spec]) => [name, { run: name, required: false, ...spec }])),
  blueprint: { worker: "foreman", start: { to: start }, stages },
});

/** Two of its stages share a role. The first runs the first of its checks, and the second the second one. */
export function docsLane({ checks = { links: {}, extra: {} }, plan = "Plan the documents." }:
  { checks?: Checks; plan?: string } = {}) {
  const names = Object.keys(checks);
  return lane("Change the documents.", "plan", {
    plan: stage("planner", plan, "write"),
    write: stage("spiker", "Write the documents.", "polish", names.slice(0, 1)),
    polish: stage("spiker", "Polish the documents.", "review", names.slice(1, 2)),
    review: review("write", "end"),
  }, checks);
}
export const webLane = (checks: Checks = { smoke: {}, spell: {} }) =>
  lane("Change the site.", "fix", { fix: stage("builder", "Fix the site.", "end") }, checks);
/** Its feature with a spike has an order that lands it. */
export const verifiedLane = () =>
  lane("Change everything.", "build", {
    build: stage("builder", "Build it.", "review"),
    review: review("build", "finish"),
    finish: stage("tester-fixer", "Finish it.", "end"),
  });

export function yaml({ lanes = {}, ...factory }: Factory): string {
  const made = JSON.parse(factoryYaml(factory));
  made["x-churn"].lanes = lanes === null ? undefined : { ...made["x-churn"].lanes, docs: docsLane(), ...lanes };
  return JSON.stringify(made);
}

interface Options {
  /** `null` makes the order in no lane. */
  lane?: string | null;
  change?: Changes;
  /** The factory is that of a project home, and the order is pinned to it. */
  home?: boolean;
}

/** The work order `t/a` in the lane `docs`, or another one. */
export function laned(t: TestContext, factory: Factory = {}, { lane = "docs", change, home }: Options = {}) {
  const text = yaml(factory);
  const { lanes: _, ...plain } = factory;
  const made = landing(t, plain, {
    lane: lane ?? undefined, change, main: { [factoryFile]: text }, home: home ? plain : undefined,
  });
  const { db, dir, git, orderId, paths, repo, all, configure } = made;
  shells.length = asked.length = 0;

  /** What the checkout declares, whatever its commits hold. */
  const declare = (declared: Factory) => writeFileSync(join(repo, factoryFile), yaml(declared));
  declare(factory);
  /** Commits a factory in the project home, and approves the commit. */
  const approveHome = (approved: Factory) => {
    const commit = git.commit("home", { [factoryFile]: yaml(approved) });
    configure({ factories: [{ path: repo, home: { path: join(dir, "home"), commit } }] });
    return commit;
  };
  if (home) db.prepare("UPDATE orders SET home_commit = ? WHERE order_id = ?").run(approveHome(factory), orderId);

  const evidence = join(paths.order("a"), "evidence");
  const runDirs = () => all("SELECT run_dir FROM attempts WHERE order_id = ? ORDER BY rowid", orderId)
    .map((row) => row.run_dir as string);
  return {
    ...made, declare, approveHome, evidence,
    /** The work is done and its review approves it. */
    reviewed(checks: string[] = []) {
      made.work(checks, lane === "docs" ? "spiker" : "builder");
      return made.review();
    },
    newestRun: () => runDirs().at(-1)!,
    brief: () => readFileSync(join(runDirs().at(-1)!, "brief.md"), "utf8"),
    /** Each check that has run since the last merge began, with the evidence directory and the plan that it was told of. */
    told: () => {
      const envs = shells.slice(shells.length - git.ran.length);
      return git.ran.map(({ check }, i) => [check, envs[i]!.CHURN_EVIDENCE, envs[i]!.CHURN_PLAN]);
    },
    asked,
    /** Writes screenshots, each with a mockup that the branch has at `mockups/<name>.png`. */
    shoot(...names: string[]) {
      mkdirSync(evidence, { recursive: true });
      for (const name of names) writeFileSync(join(evidence, `${name}.png`), `shot of ${name}`);
      const items = names.map((name) => ({ name, file: `${name}.png`, reference: `mockups/${name}.png` }));
      writeFileSync(join(evidence, "manifest.json"), JSON.stringify({ items }));
    },
    /** The code of the owner gate that waits for an answer. */
    code: () => pendingOwnerGate(db, orderId)?.code,
    /** Every row of the database. */
    rows: () =>
      Object.fromEntries(all("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
        .map(({ name }) => [name, all(`SELECT * FROM "${name}"`)])),
  };
}

type Call = [tool: string, params: object];

/** The next foreman makes these calls with its real tools, and later ones none. Gives the answers of the tools. */
export function foremanCalls(...calls: Call[]): string[] {
  const answers: string[] = [];
  foreman.acts = () => {
    foreman.acts = () => {};
    const tools = new Map<string, { execute: (id: string, params: any) => Promise<{ content: { text: string }[] }> }>();
    const on = new Map<string, (...args: any[]) => void>();
    process.env.CHURN_FOREMAN = JSON.stringify(asked.at(-1)!.context);
    try {
      foremanTools({
        registerTool: (tool: any) => void tools.set(tool.name, tool),
        on: (event: string, handler: any) => void on.set(event, handler),
      } as Parameters<typeof foremanTools>[0]);
    } finally {
      delete process.env.CHURN_FOREMAN;
    }
    for (const [name, params] of calls) {
      // A tool has done its work when `execute` returns its promise.
      void tools.get(name)!.execute(name, params).then(({ content }) => answers.push(content[0]!.text));
      on.get("tool_execution_end")!({ toolCallId: name, toolName: name, result: { content: [] }, isError: false }, {});
    }
  };
  return answers;
}

const draft = {
  title: "Say more", need: "The text is short.", evidence: [], decisions: { follows: [], needs_adr: null },
  assumptions: [], decided: [],
};
const orderDraft = {
  ...draft, kind: "docs", outcome: [{ id: "o1", text: "The text is long." }],
  acceptance: [{ outcome: "o1", check: "inspect", where: "readme.txt", shows: "more text" }],
  scope: { change: ["readme.txt"], add: [], leave: [] },
} as const;

type Db = Parameters<typeof createRequest>[0];
const request = (db: Db, repo: string, result: object) => {
  const id = createRequest(db, { repo, text: "Say more." });
  finishRequest(db, id, result as Parameters<typeof finishRequest>[2]);
  return id;
};
/** A request whose draft is one work order with these fields. */
export const draftedOrder = (db: Db, repo: string, fields: object = {}) =>
  request(db, repo, { kind: "order", order: { ...orderDraft, ...fields } });
/** A request whose draft is a feature with a slice of each kind. */
export function draftedFeature(db: Db, repo: string, kinds: string[], fields: object = {}) {
  const slices = kinds.map((kind, i) => ({
    id: `s${i}`, title: `Slice ${i}`, kind, change: "c", outcome: "o", proof: { check: "inspect", where: "w", shows: "s" },
    touches: [], adds: [], after: i ? [`s${i - 1}`] : [],
  }));
  return request(db, repo, { kind: "feature", feature: { ...draft, slices, ...fields } });
}

/** A lane definition that adds the lane `research`, as the field of a draft. */
export const laneDefinition = {
  lane_definition: {
    operation: "add", lane: "research", goal: "Answer questions.",
    stages: [{ id: "study", role: "builder", purpose: "Find the answer.", checks: [] }],
    new_roles: [], checks: [], approvals: [],
  },
  scope: { change: [factoryFile], add: [], leave: [] },
};

/** A file in `dir` with this text. */
export function textFile(dir: string, text: string): string {
  const path = join(dir, "text.md");
  writeFileSync(path, text);
  return path;
}

export { factoryFile, someFiles } from "./landing-16-30-fixtures.ts";
