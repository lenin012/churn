// Two lanes of one factory, each from the owner's request to its landing (ADR 0081). The real hc, wt and git, a fake
// model for the foreman, a stand-in for the curator's pi, and stub workers.
import {
  CHURN_STATE_DIR, churn, git, HOME, makeRepo, PROJECT_STATE_DIR, repo, root, TEST_LIMIT_MS, until, worker,
} from "../env.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openDb } from "../../src/db.ts";
import type { OrderDraft } from "../../src/draft.ts";
import { type Call, fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { exited, mergeRow, orderState, requestEnded, requestRow, waking } from "../wait-state.ts";

const ledger = join(root, "ledger");
const check = (name: string, more = "") =>
  `${name}: { run: ${JSON.stringify(`echo ${name} $(git rev-parse HEAD) >> ${ledger}`)}${more} }`;
/** Optional, because no stage of implementers and reviewers can run it: only the landing does. */
const addition = (name: string) => check(name, ", required: false");

const lanes = `  lanes:
    product:
      goal: Change the product.
      checks:
        ${addition("unit")}
      blueprint:
        worker: foreman
        start: { to: product-plan }
        stages:
          product-plan: { worker: planner, prompt: Plan., to: product-work }
          product-work: { worker: implementer, prompt: Do it., to: product-review }
          product-review:
            worker: reviewer
            prompt: Review.
            to:
              - stage: product-work
                when: Changes.
                x-churn: { outcomes: [changes_requested] }
              - stage: end
                when: Approved.
                x-churn: { outcomes: [approve] }
    docs:
      goal: Change the documents.
      checks:
        ${addition("links")}
      blueprint:
        worker: foreman
        start: { to: docs-work }
        stages:
          docs-work: { worker: implementer, prompt: Do it., to: docs-edit }
          docs-edit:
            worker: editor
            prompt: Edit.
            to:
              - stage: docs-work
                when: Changes.
                x-churn: { outcomes: [changes_requested] }
              - stage: end
                when: Approved.
                x-churn: { outcomes: [approve] }
`;

const factory = foremanFactory();
makeRepo({
  ...factory,
  ".factory/factory.yaml": factory[".factory/factory.yaml"]!
    .replace("    target: main\n", "    target: main\n    policy: auto\n")
    .replace(/fixed: \{ run: .*\}/, () => check("common"))
    .replace("[fixed]", "[common]")
    .replace("\nblueprint:\n", () => `\n${lanes}blueprint:\n`),
  "src/a.ts": "export const answer = 42;\n",
  ".factory/workers/implementer/worker.md": worker("implement"),
  ".factory/workers/reviewer/worker.md": worker("review"),
  ".factory/workers/editor/worker.md": worker("review"),
  ".factory/workers/curator/worker.md": `---
description: The curator of the test factory.
harness:
  type: pi
  model: fake/fake
---
You are the curator of the test factory.
`,
});
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);

// The curator's pi makes the tool calls that the request's text holds.
const standIn = join(root, "pi.mjs");
writeFileSync(standIn, `#!/usr/bin/env node
const args = process.argv.slice(2);
const script = JSON.parse(args.at(-1).split("\\n\\n")[1]);
const tools = {};
const extension = await import(args[args.indexOf("-e") + 1]);
extension.default({ registerTool: (tool) => (tools[tool.name] = tool), on: () => {} });
let refused;
for (const [name, params] of script.calls) {
  await tools[name].execute("c", params).catch((error) => (refused = { stopReason: "error", errorMessage: error.message }));
}
console.log(JSON.stringify({ type: "message_end", message: { role: "assistant", content: [], stopReason: "toolUse", ...refused } }));
`, { mode: 0o700 });
process.env.CHURN_PI = standIn;

const changes = [
  {
    lane: "product", title: "Change the product", slug: "change-the-product", file: "product.txt", addition: "unit",
    roles: ["planner", "implementer", "reviewer"],
  },
  {
    lane: "docs", title: "Write the guide", slug: "write-the-guide", file: "guide.md", addition: "links",
    roles: ["implementer", "editor"],
  },
];

const draftOf = ({ lane, title, file }: (typeof changes)[number]): OrderDraft => ({
  lane,
  lane_reason: `It belongs to ${lane}.`,
  title,
  kind: "feat",
  need: "A file is missing.",
  evidence: [{ claim: "The answer is 42.", file: "src/a.ts", quote: "export const answer = 42;" }],
  outcome: [{ id: "o1", text: "The file is there." }],
  acceptance: [{ outcome: "o1", check: "inspect", where: file, shows: "yes" }],
  scope: { change: [], add: [file], leave: [] },
  decisions: { follows: [], needs_adr: null },
  assumptions: [],
  decided: [],
});

/** The foreman runs the lane's stages in turn, and merges what the last one approved. */
function foreman({ file, roles }: (typeof changes)[number]) {
  const work: Record<string, string> = {
    planner: "say Planned.\\nOUTCOME: done",
    implementer: `write ${file} yes\nsay Did it.\\nCOMMIT: feat: add ${file}\\nOUTCOME: done`,
    reviewer: "say OUTCOME: approve",
    editor: "say OUTCOME: approve",
  };
  const run = (index: number): Call[] => [
    ["add_task", { role: roles[index]!, brief: `Do it.\n\nstub:\n${work[roles[index]!]}` }],
    ["start_attempt", { task: index + 1 }],
  ];
  return (prompt: string): Call[] => {
    if (prompt.includes("a new work order")) return run(0);
    if (prompt.includes("The review approved the change.")) return [["merge", {}]];
    const ended = roles.findIndex((role) => prompt.includes(`(${role}) ended.`));
    return ended >= 0 && ended + 1 < roles.length ? run(ended + 1) : [];
  };
}

function rows(sql: string, ...values: string[]): any[] {
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    return db.prepare(sql).all(...values).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}

function output(args: string[]): any {
  const result = churn(args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("a request of each lane waits for the owner, and lands by its lane's route and gate", { timeout: TEST_LIMIT_MS }, async () => {
  const requests = changes.map((change) => {
    model.scripts[change.slug] = foreman(change);
    const file = join(root, `${change.slug}.json`);
    writeFileSync(file, JSON.stringify({ calls: [["propose_order", draftOf(change)]] }));
    return output(["curate", "new", "--text-file", file]).request as string;
  });
  for (const id of requests) {
    await until(() => requestEnded(id), `request ${id} to end`);
    await exited([requestRow(id)!.runner_pid]);
  }

  const listed = output(["curate", "list", "--json"]).requests;
  for (const [i, { lane }] of changes.entries()) {
    const request = listed.find((request: any) => request.request === requests[i]);
    assert.equal(request.state, "drafted", request.reason);
    const { order } = request.entries.at(-1);
    assert.deepEqual([order.lane, order.lane_reason], [lane, `It belongs to ${lane}.`]);
  }
  assert.equal(rows("SELECT 1 FROM orders").length, 0);

  const orders = requests.map((id) => output(["curate", "hand-in", id]).orders[0].order as string);
  for (const id of orders) {
    await until(() => orderState(id) !== "open" && !mergeRow(id) && !waking(id), `${id} to land`);
    assert.equal(orderState(id), "merged", rows("SELECT reason FROM orders WHERE order_id = ?", id)[0].reason);
  }

  const ran = readFileSync(ledger, "utf8").trim().split("\n").map((line) => line.split(" ") as [string, string]);
  const roster = output(["roster", "--json"]).repos[0].orders;
  const { events } = output(["outbox", "--json", "--repo", repo]);
  for (const [i, { lane, file, addition, roles }] of changes.entries()) {
    const id = orders[i]!;
    assert.deepEqual(
      rows(`SELECT role FROM attempts JOIN tasks USING (task_id) WHERE attempts.order_id = ? ORDER BY attempts.rowid`, id)
        .map(({ role }) => role),
      roles,
    );

    const landed = rows("SELECT merged_commit FROM orders WHERE order_id = ?", id)[0].merged_commit as string;
    const gate = ["common", addition].sort();
    const proofs = rows(
      "SELECT name, passed FROM proofs WHERE order_id = ? AND commit_sha = ? AND instr(log_path, '/merge/')", id, landed);
    assert.deepEqual(proofs.map(({ name }) => name).sort(), gate);
    assert.ok(proofs.every(({ passed }) => passed));
    assert.deepEqual([...new Set(ran.filter(([, commit]) => commit === landed).map(([name]) => name))].sort(), gate);

    assert.equal(roster.find((order: any) => order.order === id).lane, lane);
    const own = events.filter(({ data }: any) => data.id === id || data.orderId === id);
    assert.ok(own.some(({ name }: any) => name === "order.merged"));
    assert.deepEqual([...new Set(own.map(({ data }: any) => data.lane))], [lane]);

    assert.equal(git(repo, "show", `main:${file}`), "yes");
  }
});
