// The repository, the stand-in for pi, and the helpers that the curator tests share; each test process that imports it
// gets its own. The curator tests are split over their files by their number of curator runs and wakes, not by measured
// time.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import type { FeatureDraft, OrderDraft } from "../src/draft.ts";
import { HOME, makeRepo, PROJECT_STATE_DIR, repo, root, CHURN_STATE_DIR, churn, until } from "./env.ts";
import { fakeModel } from "./fake.ts";
import { foremanFactory } from "./foreman-factory.ts";
import { drained, exited, requestEnded, requestRow, waking, wakesLogged } from "./wait-state.ts";

const factory = foremanFactory();
makeRepo({
  ...factory,
  // A new name of this shape is refused until the repository or an answer holds it.
  ".factory/factory.yaml": factory[".factory/factory.yaml"]!.replace(
    "  id: t\n", "  id: t\n  curator: { publicNames: ['ERR_[A-Z]+'] }\n",
  ),
  "src/a.ts": "export const answer = 42;\n",
  ".factory/workers/curator/worker.md": `---
description: The curator of the test factory.
harness:
  type: pi
  model: fake/fake
---
You are the curator of the test factory.
`,
});
// The foreman of a handed in order. With no script it takes no action, so the order ends blocked and no worker starts.
export const model = await fakeModel(CHURN_STATE_DIR!, HOME!);

// The commands, with a stand-in for pi that does what the request text says, or the script file of its session.
const standIn = join(root, "pi.mjs");
writeFileSync(standIn, `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
const session = import.meta.dirname + "/" + args[args.indexOf("--session-id") + 1];
appendFileSync(session + ".prompts", JSON.stringify(args.at(-1)) + "\\n");
const appended = args.filter((_, i) => args[i - 1] === "--append-system-prompt");
appendFileSync(session + ".system", appended.join("\\n\\n"));
// A first prompt is a heading, a blank line and the request, whose lines an external one has quoted.
const script = JSON.parse(existsSync(session + ".json")
  ? readFileSync(session + ".json", "utf8")
  : args.at(-1).split("\\n\\n")[1].replace(/^> /gm, ""));
const tools = {};
const extension = await import(args[args.indexOf("-e") + 1]);
extension.default({ registerTool: (tool) => (tools[tool.name] = tool), on: () => {} });
let refused;
for (const [name, params] of script.calls) {
  await tools[name].execute("c", params).catch((error) => (refused = { stopReason: "error", errorMessage: error.message }));
}
while (script.waitFor && !existsSync(script.waitFor)) await new Promise((done) => setTimeout(done, 50));
const message = { role: "assistant", content: [], stopReason: "toolUse", ...script.message, ...refused };
console.log(JSON.stringify({ type: "message_end", message }));
`, { mode: 0o700 });
process.env.CHURN_PI = standIn;

export const list = () => {
  const result = churn(["curate", "list", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).requests as any[];
};

export const curateNew = (script: object, ...args: string[]) => {
  const file = join(root, "request.txt");
  writeFileSync(file, JSON.stringify(script));
  return churn(["curate", "new", "--text-file", file, ...args]);
};

/** Runs one synchronous command as a driver session's shell would, with its mark. */
export function marked<T>(run: () => T): T {
  process.env.CHURN_DRIVER = "1";
  try {
    return run();
  } finally {
    delete process.env.CHURN_DRIVER;
  }
}

export function submit(script: object, ...args: string[]): string {
  const result = curateNew(script, ...args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).request;
}

export const listed = (id: string) => list().find((request) => request.request === id);
export const ended = async (id: string) => {
  await until(() => requestEnded(id), `request ${id} to end`);
  return listed(id);
};
/** Until the process of the request's newest run has exited. */
export const runEnded = (id: string) => exited([requestRow(id)!.runner_pid]);

export const question = { field: "outcome.o1", question: "Which?", options: ["43", "44"], default: "43", blocks: true };
export const draft: OrderDraft = {
  title: "Change the answer",
  kind: "fix",
  need: "The answer is wrong.",
  evidence: [{ claim: "The answer is 42.", file: "src/a.ts", quote: "export const answer = 42;" }],
  outcome: [{ id: "o1", text: "The answer is 43." }],
  acceptance: [{ outcome: "o1", check: "inspect", where: "src/a.ts", shows: "43" }],
  scope: { change: ["src/a.ts"], add: ["new.ts"], leave: [] },
  decisions: { follows: [], needs_adr: null },
  // With a guess, so that it waits for the owner.
  assumptions: [{ field: "scope.add", kind: "internal", text: "A new file holds it." }],
  decided: [],
};
export const clean: OrderDraft = { ...draft, assumptions: [] };
export const slice = (id: string): FeatureDraft["slices"][number] => ({
  id, title: id, kind: "feat", change: "Change it.", outcome: "It is changed.",
  proof: { check: "inspect", where: `${id}.ts`, shows: "the change" }, touches: [], adds: [`${id}.ts`], after: [],
});
const { title, need, evidence, decisions, decided } = draft;
export const sliced: FeatureDraft = {
  title, need, evidence, decisions, assumptions: [], decided, slices: [slice("s1"), slice("s2")],
};

export const asks = (waitFor: string) => ({ calls: [["ask_owner", { questions: [question] }]], waitFor });
export const runners = (id: string) => spawnSync("pgrep", ["-f", `curate-run ${id}`], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);

/** `churn curate answer`, after telling the stand-in what to do with it. */
export function answer(id: string, text: string, script: object, ...args: string[]) {
  writeFileSync(join(root, `${id}.json`), JSON.stringify(script));
  const file = join(root, "answer.txt");
  writeFileSync(file, text);
  return churn(["curate", "answer", id, "--text-file", file, ...args]);
}

export async function answered(id: string, text: string, script: object) {
  const result = answer(id, text, script);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { request: id });
  return ended(id);
}

export const prompts = (id: string): string[] =>
  readFileSync(join(root, `${id}.prompts`), "utf8").trim().split("\n").map((line) => JSON.parse(line));
export const said = (text: string) => `The owner answered:\n\n${text}`;
export const kinds = (request: any) => request.entries.map((entry: any) => entry.kind);

export const asking = { calls: [["ask_owner", { questions: [question] }]] };
export const proposing = (order: OrderDraft) => ({ calls: [["propose_order", order]] });

/** Rows of the database that the commands use. */
export function rows(sql: string, ...values: string[]): any[] {
  const state = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    return state.prepare(sql).all(...values).map((row) => ({ ...row }));
  } finally {
    state.close();
  }
}
export const orderCount = () => rows("SELECT 1 FROM orders").length;

export function handIn(id: string): { order: string; slug: string }[] {
  const result = churn(["curate", "hand-in", id]);
  assert.equal(result.status, 0, result.stderr);
  const { request, orders } = JSON.parse(result.stdout);
  assert.equal(request, id);
  return orders;
}

/** Until the foreman is done with a woken order, so that its wake does not write into a deleted directory. */
export const blocked = (slug: string) =>
  until(
    () => rows("SELECT state FROM orders WHERE slug = ?", slug)[0].state === "blocked" && !waking(`t/${slug}`),
    `${slug} to be blocked`,
  );
export const woken = (slug: string) => existsSync(join(PROJECT_STATE_DIR, "orders", slug, "wake.log"));

/** A run shows `drafted` for a moment before it hands in, so this waits for more than the end of the run. */
export const handedIn = async (id: string) => {
  await until(() => requestRow(id)!.state === "handed_in", `request ${id} to be handed in`);
  return listed(id);
};
export const newestOrder = () => rows("SELECT order_id, slug, goal FROM orders ORDER BY rowid DESC LIMIT 1")[0];

/** A handed in order that its wake has left blocked. */
export async function blockedOrder(): Promise<{ order: string; slug: string }> {
  const id = submit(proposing(draft));
  await ended(id);
  const [made] = handIn(id);
  await blocked(made!.slug);
  return made!;
}

export function say(orderId: string, text: string, ...args: string[]) {
  const file = join(root, "say.txt");
  writeFileSync(file, text);
  return churn(["say", orderId, "--text-file", file, ...args]);
}

/** How often the order has been woken, once no wake of it is left. */
export async function wakes({ order, slug }: { order: string; slug: string }) {
  await drained(`main.ts wake-run ${order}$`);
  assert.ok(woken(slug), `${slug} has no wake.log`);
  return wakesLogged(order);
}

/** Once no run of the request is left, asserts that no needless one was started: it would log that it found no work. */
export async function noSecondRun(id: string) {
  await drained(`curate-run ${id}`);
  const log = readFileSync(join(PROJECT_STATE_DIR, "requests", id, "curate.log"), "utf8");
  assert.ok(!log.includes(`request ${id} is asked`), log);
}

/** Once the request's run has ended and its runner has exited, so that nothing more can hand it in. */
export const settled = async (id: string) => {
  const request = await ended(id);
  await runEnded(id);
  return request;
};
