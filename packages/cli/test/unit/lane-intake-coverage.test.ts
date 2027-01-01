import assert from "node:assert/strict";
import { test } from "node:test";
import type { FactoryDefinition } from "@churn/contracts";
import { laneDefinition, resolveLane } from "@churn/definition";
import { addInput, blockOrder, createOrder, createRequest, finishRequest, handIn, nextEvent, openDb, orderHistory, ordersInLane, requestById, setMerged } from "../../src/db.ts";
import { groundOrder, type OrderDraft, type Rules } from "../../src/draft.ts";
import { eventPrompt } from "../../src/prompt.ts";

const routes = {
  roles: { writer: { kind: "custom" }, fixer: { kind: "custom" }, helper: { kind: "custom" } },
  lanes: {
    docs: {
      goal: "Change the documents.", start: "write",
      checks: { fixed: { run: "echo fixed" }, links: { run: "echo old-links" } },
      stages: {
        write: { name: "write", role: "writer", checks: ["links"], to: [{ to: "polish", outcomes: ["done"] }] },
        polish: { name: "polish", role: "helper", checks: ["links"], to: [{ to: "end", outcomes: ["done"] }] },
      },
    },
    hotfix: {
      goal: "Fix an urgent bug.", start: "repair",
      checks: { fixed: { run: "echo fixed" }, smoke: { run: "echo old-smoke" } },
      stages: {
        repair: { name: "repair", role: "fixer", checks: ["smoke"], to: [{ to: "polish", outcomes: ["done"] }] },
        polish: { name: "polish", role: "helper", checks: ["smoke"], to: [{ to: "end", outcomes: ["done"] }] },
      },
    },
  },
} as unknown as FactoryDefinition;

test("eventPrompt shows each lane's own route and omits it for an implicit order", () => {
  const db = openDb(":memory:");
  try {
    const { orderId } = createOrder(db, { factory: "t", repo: "/repo", slug: "prompt", title: "Prompt", goal: "g", direct: true, definitionHash: "h" });
    addInput(db, orderId, "Begin.");
    const history = orderHistory(db, orderId);
    const event = nextEvent(db, orderId)!;
    for (const [id, stage, role, check, foreignRole, foreignCheck] of [
      ["docs", "write", "writer", "links", "fixer", "smoke"],
      ["hotfix", "repair", "fixer", "smoke", "writer", "links"],
    ] as const) {
      const definition = laneDefinition(routes, id);
      const roles = [role, "helper"].sort();
      const sent = eventPrompt(history, event, { roles, attempts: 2, lane: { id, goal: routes.lanes![id]!.goal, definition } });
      assert.ok(sent.includes(`Roles that may have a task: ${roles.join(", ")}\n\n`), sent);
      assert.ok(sent.includes(`Lane: ${id}\n  Goal: ${routes.lanes![id]!.goal}\n  Entry stage: ${stage}\n`), sent);
      assert.ok(sent.includes(`    ${stage}: worker ${role} (custom); checks: ${check}; gate: none\n      to polish on done\n`), sent);
      assert.ok(sent.includes(`    polish: worker helper (custom); checks: ${check}; gate: none\n      to end on done\n`), sent);
      assert.ok(sent.includes(`  Landing needs these checks: fixed, ${check}\n`), sent);
      assert.ok(sent.includes("skip a kind that the lane lacks."), sent);
      assert.doesNotMatch(sent, new RegExp(`worker ${foreignRole}\\b|\\b${foreignCheck}\\b`));
    }
    assert.doesNotMatch(eventPrompt(history, event, { roles: [], attempts: 2 }), /^\s*(Lane:|Landing needs)/m);
  } finally { db.close(); }
});

test("laneDefinition gives a shared role its own lane's check names and commands", () => {
  for (const [id, check] of [["docs", "links"], ["hotfix", "smoke"]] as const) {
    const view = laneDefinition(routes, id);
    const checks = Object.values(view.stages).filter((stage) => stage.role === "helper").flatMap((stage) => stage.checks);
    assert.deepEqual(checks, [check]);
    assert.deepEqual(checks.map((name) => [name, view.checks[name]!.run]), [[check, `echo old-${check}`]]);
  }
});

test("resolveLane lists every lane and goal for missing and unknown choices", () => {
  const definition = { lanes: { docs: { goal: "Write docs." }, research: { goal: "Find answers." } } } as unknown as FactoryDefinition;
  const choices = "this factory's lanes are:\n  docs: Write docs.\n  research: Find answers.";
  assert.throws(() => resolveLane(definition), { message: `a lane is required; ${choices}` });
  assert.throws(() => resolveLane(definition, "missing"), { message: `there is no lane "missing"; ${choices}` });
  assert.equal(resolveLane(definition, "docs"), "docs");
});

const draft: OrderDraft = {
  title: "Change docs", kind: "fix", need: "Improve docs.", evidence: [],
  outcome: [{ id: "o1", text: "Docs improve." }],
  acceptance: [{ outcome: "o1", check: "inspect", where: "docs", shows: "Improved." }],
  scope: { change: [".factory/factory.yaml"], add: [], leave: [] },
  decisions: { follows: [], needs_adr: null }, assumptions: [], decided: [],
  lane_definition: {
    operation: "change", lane: "docs", goal: "Improve docs.",
    stages: [{ id: "build", role: "writer", purpose: "Write.", checks: ["typecheck"] }],
    new_roles: [], checks: [], approvals: [],
  },
};

test("handIn records no lane on the request and its order", () => {
  const db = openDb(":memory:");
  try {
    for (const [slug, lane] of [["omitted", undefined], ["null", null]] as const) {
      const request = createRequest(db, { repo: "/repo", text: slug });
      finishRequest(db, request, { kind: "order", order: draft });
      assert.equal(requestById(db, request).state, "drafted");
      const factory = lane === undefined ? { id: "t", hash: "h" } : { id: "t", hash: "h", lane };
      const made = handIn(db, request, factory, () => [{ id: slug, slug, title: slug, goal: "g", after: [], kind: "fix", need: "n", files: [] }]);
      assert.equal(made.length, 1);
      assert.equal(requestById(db, request).state, "handed_in");
      const rows = db.prepare(`SELECT requests.lane AS request_lane, orders.lane AS order_lane, orders.order_id
        FROM requests JOIN request_orders USING (request_id) JOIN orders USING (order_id) WHERE requests.request_id = ?`).all(request);
      assert.deepEqual(rows.map((row) => ({ ...row })), [{ request_lane: null, order_lane: null, order_id: made[0]!.orderId }]);
    }
  } finally { db.close(); }
});

test("ordersInLane lists only open and blocked orders of the same repository and lane", () => {
  const db = openDb(":memory:");
  try {
    const make = (slug: string, repo = "/repo", lane = "docs") => createOrder(db, {
      factory: "t", repo, lane, slug, title: `Title ${slug}`, goal: "g", direct: true, definitionHash: "h",
    }).orderId;
    const first = make("first");
    const merged = make("merged");
    const blocked = make("blocked");
    make("other-lane", "/repo", "research");
    make("other-repo", "/other");
    const last = make("last");
    setMerged(db, merged, "commit");
    blockOrder(db, blocked, "waiting");
    assert.deepEqual(ordersInLane(db, "/repo", "docs"), [
      { order: first, title: "Title first", state: "open" },
      { order: blocked, title: "Title blocked", state: "blocked" },
      { order: last, title: "Title last", state: "open" },
    ]);
  } finally { db.close(); }
});

test("groundOrder refuses an undeclared role and a factory-wide check added to a lane", () => {
  const rules: Rules = {
    mustAsk: [], publicNames: [], answers: "", exists: () => false,
    definition: {
      lanes: { docs: { goal: "Docs.", stages: [{ id: "build", role: "writer", checks: ["typecheck"] }], checks: ["typecheck"] } },
      roles: { writer: { kind: "implement", description: "Writes." } }, checks: ["typecheck"], files: [".factory/factory.yaml"],
    },
  };
  assert.deepEqual(groundOrder(draft, "/repo", rules), []);
  const unknown = structuredClone(draft);
  unknown.lane_definition!.stages[0]!.role = "unknown";
  assert.deepEqual(groundOrder(unknown, "/repo", rules), ["Stage build has role unknown, which is neither declared nor in new_roles."]);
  const duplicate = structuredClone(draft);
  duplicate.lane_definition!.checks.push({ name: "typecheck", run: "npm run typecheck", why: "Check types." });
  assert.deepEqual(groundOrder(duplicate, "/repo", rules), ["The added check typecheck is factory-wide already."]);
});
