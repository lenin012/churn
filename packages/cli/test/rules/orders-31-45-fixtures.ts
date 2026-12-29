// For the rules orders-31 to orders-45: the work order of `lanes-01-13-fixtures.ts`, with a pi that a test ends itself, the
// environment of each check, `churn` run in this process, and a repository that a grant covers.
import { factoryFile, laned, verifiedLane, yaml } from "./lanes-01-13-fixtures.ts";
import childProcess from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync, writeSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { TestContext } from "node:test";
import type { FeatureDraft, OrderDraft } from "../../src/draft.ts";
import type { ForemanContext } from "../../src/foreman.ts";

/** Takes the place of the next runs of pi, while it is set. It gets the file that pi writes its messages to. */
export const pi: { child?: (output: number) => unknown } = {};
/** The environment of each shell of a check, in turn. */
export const checkEnvs: Record<string, string | undefined>[] = [];

// Over the stand-ins of the fixtures below this one, which still refuse all that they do not know.
const { spawn } = childProcess as unknown as { spawn: (...args: any[]) => unknown };
Object.assign(childProcess, {
  spawn(file: string, args: string[], options: any) {
    if (file === "sh") checkEnvs.push(options.env);
    return file === "pi" && pi.child ? pi.child(options.stdio[1]) : spawn(file, args, options);
  },
});
syncBuiltinESMExports();

const { exitCode } = await import("./project.ts");
const { authorityOf } = await import("../../src/admission.ts");
const { createRequest, finishRequest, linkWork, requestRevision, requestRows } = await import("../../src/db.ts");
const { handInDelegated } = await import("../../src/delegated-hand-in.ts");
const { issueGrant } = await import("../../src/delegation.ts");
const { default: foremanTools } = await import("../../src/foreman.ts");

/** A pi that says `text` and then runs until it is killed or `ends` is called, and the signals that it got. */
export function openPi(text: string) {
  const child = new EventEmitter();
  const signals: string[] = [];
  let begin = () => {};
  const begun = new Promise<void>((resolve) => (begin = resolve));
  Object.assign(child, {
    stderr: new PassThrough(),
    kill(signal: string) {
      signals.push(signal);
      child.emit("close", null, signal);
    },
  });
  pi.child = (output) => {
    pi.child = undefined;
    // Now, because the runtime closes its own side of the file once pi has started.
    const message = { role: "assistant", stopReason: "stop", content: [{ type: "text", text }] };
    writeSync(output, `${JSON.stringify({ type: "message_end", message })}\n`);
    begin();
    return child;
  };
  return { begun, signals, ends: () => void child.emit("close", 0, null) };
}

/** The next run of pi fails with this complaint, after `acts`. */
export function failingPi(complaint: string, acts: () => void) {
  pi.child = () => {
    pi.child = undefined;
    acts();
    const child = Object.assign(new EventEmitter(), { stderr: new PassThrough(), kill() {} });
    child.stderr.end(complaint);
    child.stderr.on("end", () => child.emit("close", 1, null));
    return child;
  };
}

/** The names of the tools that the foreman's extension registers for this context. */
export function toolNames(context: ForemanContext): string[] {
  const names: string[] = [];
  process.env.CHURN_FOREMAN = JSON.stringify(context);
  try {
    foremanTools({ registerTool: ({ name }) => void names.push(name), on: () => {} });
  } finally {
    delete process.env.CHURN_FOREMAN;
  }
  return names;
}

let runs = 0;
/** Runs `churn` with these arguments in the repository, and gives its exit code. */
export async function churn(t: TestContext, repo: string, ...args: string[]): Promise<number> {
  const { argv } = process;
  const cwd = t.mock.method(process, "cwd", () => repo);
  process.argv = [process.execPath, "churn", ...args];
  try {
    // Another address each time, because a module runs once.
    return await exitCode(async () => void (await import(`../../src/main.ts?run=${++runs}`)));
  } finally {
    process.argv = argv;
    cwd.mock.restore();
  }
}

/** The lanes of the routes that a feature can take, beside `docs`, which reviews and does not verify. */
export function routes() {
  const { ui } = JSON.parse(yaml({}))["x-churn"].lanes;
  ui.blueprint.stages.work.to = "fix";
  ui.blueprint.stages.fix = { worker: "tester-fixer", prompt: "Verify it.", to: "review" };
  const unreviewed = verifiedLane();
  Object.assign(unreviewed.blueprint.stages, { build: { worker: "builder", prompt: "Build it.", to: "finish" } });
  delete (unreviewed.blueprint.stages as Record<string, unknown>).review;
  return { whole: verifiedLane(), unreviewed, ui };
}

/** `factory.yaml` without lanes, whose top-level blueprint is that of the lane `whole`. */
export function laneless(): string {
  const factory = JSON.parse(yaml({ lanes: null }));
  factory.blueprint = verifiedLane().blueprint;
  return JSON.stringify(factory);
}

/** The account's sign-in for pi, which an installation with a side needs. */
export function signIn(dir: string): string {
  const at = join(dir, "sign-in");
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, "auth.json"), "{}");
  return at;
}

export const criterion = "An error has a name.";
/** A draft that fits the grant of `granted`. */
export const fitting: OrderDraft = {
  title: "Name the error", kind: "feat", need: "An error has no name.", evidence: [],
  outcome: [{ id: "o1", text: criterion }],
  acceptance: [{ outcome: "o1", check: "test", where: "src/a.test.ts", shows: "the name" }],
  scope: { change: [], add: ["src/a.ts"], leave: [] },
  decisions: { follows: [], needs_adr: null }, assumptions: [], decided: [],
};
/** The same as a feature of two slices. */
export const fittingFeature: FeatureDraft = {
  title: "Name the errors", need: fitting.need, evidence: [], decisions: fitting.decisions, assumptions: [], decided: [],
  slices: ["s1", "s2"].map((id) => ({
    id, title: `Slice ${id}`, kind: "feat", change: "c", outcome: criterion,
    proof: { check: "test", where: "src/a.test.ts", shows: "the name" }, touches: [], adds: ["src/a.ts"], after: [],
  })),
};

/** A project on a side, with an outcome grant for `src/**` but `src/keep/**`. `src/locked/**` is protected. */
export async function granted(t: TestContext, { lanes = false, concurrent = 2 } = {}) {
  const l = laned(t, lanes ? {} : { lanes: null }, { lane: lanes ? "docs" : null });
  const factory = JSON.parse(yaml(lanes ? {} : { lanes: null }));
  factory["x-churn"].protectedPaths = ["src/locked/**"];
  writeFileSync(join(l.repo, factoryFile), JSON.stringify(factory));
  l.configure({
    side: "personal", accounts: { personal: { piSignInDir: signIn(l.dir) } }, factories: [{ path: l.repo }],
    trees: [{ path: l.dir, accounts: ["personal"] }],
  });
  const authority = await authorityOf(l.repo);
  const scope = { paths: ["src/**"], leave: ["src/keep/**"] };
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
  const { grantId } = issueGrant(l.db, authority, "issue", {
    level: "outcome", outcome: "errors have names",
    criteria: [{ id: "o1", text: criterion, check: "test", evidence: "automated" }],
    scope, actions: ["submit", "hand_in"], choices: [], limits: { retries: 1, concurrent, ceilingMicros: null }, expiresAt,
  });
  const link = (subjectId: string, kind: "request" | "order") =>
    linkWork(l.db, { subjectId, repo: authority.repo, kind, grantId, scope });
  const woken: string[] = [];
  return {
    ...l, authority, grantId, expiresAt, link, woken,
    /** A request under the grant, with this draft. */
    drafted(draft: Partial<OrderDraft> | FeatureDraft = {}, origin: "external" | "owner" = "external") {
      const requestId = createRequest(l.db, { repo: l.repo, text: "Name the error.", origin });
      link(requestId, "request");
      finishRequest(l.db, requestId,
        "slices" in draft ? { kind: "feature", feature: draft } : { kind: "order", order: { ...fitting, ...draft } });
      return requestId;
    },
    /** Hands the request's draft in under the grant. */
    handIn(requestId: string) {
      const revision = requestRevision(requestRows(l.db).find((row) => row.requestId === requestId)!)!;
      return handInDelegated(
        { db: l.db, paths: l.paths, authority, wake: (_, { orderId }) => void woken.push(orderId) as undefined },
        { id: randomUUID(), grantId, actor: "assistant" }, { requestId, revision },
      );
    },
    /** The orders that were made beside `t/a`. */
    made: () => l.all("SELECT order_id FROM orders WHERE order_id != 't/a' ORDER BY rowid").map((row) => row.order_id as string),
  };
}
