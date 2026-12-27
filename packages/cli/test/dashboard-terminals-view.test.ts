// The shipped dashboard.js draws the terminals, in a DOM that has only what the script uses.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { runInNewContext } from "node:vm";
import { lineOf, type LineOrder } from "../src/dashboard-line.ts";
import { linked, readTerminals } from "../src/dashboard-terminals.ts";

const dir = mkdtempSync(join(tmpdir(), "churn-terminals-view-"));
after(() => rmSync(dir, { recursive: true, force: true }));
Object.assign(process.env, {
  HOME: dir,
  CHURN_STATE_DIR: join(dir, "state"),
  CHURN_CONFIG_DIR: join(dir, "config"),
  HC_SESSION: "churn-test-view",
  PATH: `${dir}:${process.env.PATH}`,
});

const NOW = Date.parse("2026-01-02T12:00:00Z");
const HOUR = 3_600_000;
const INJECTED = "<img src=x onerror=alert(1)>";

const write = (file: string, value: unknown) => writeFileSync(join(dir, file), JSON.stringify(value));
const listed = (address: string, fields: object = {}) =>
  ({ address, state: "live", name: address, agent: "claude", cwd: `${dir}/work`, created_ms: NOW - 2 * HOUR, ...fields });

writeFileSync(join(dir, "hc"), `#!/bin/sh
case "$1" in
  ls) exec /bin/cat '${dir}/ls.json' ;;
  machine) exec /bin/cat '${dir}/machines.json' ;;
  get) exec /bin/cat "${dir}/get-$(printf %s "$2" | /usr/bin/tr / _).json" ;;
esac
exit 2
`, { mode: 0o755 });
write("ls.json", {
  terminals: [
    listed("worker", { where: "tab 1" }),
    listed("child"),
    listed("free", { name: INJECTED }),
    listed("done", { state: "finished" }),
    listed("box/stray"),
    // It has no get file, so its details fail.
    { address: "ghost/bare", state: "live" },
  ],
});
write("machines.json", {
  machines: [
    { name: "box", state: "connected" },
    { name: "idle", state: "connected" },
    { name: "far", state: "needs_login" },
    { name: "down", state: "unreachable" },
  ],
});
write("get-worker.json", {
  status: { state: "blocked", kind: "permission" },
  labels: { "churn.repo": "/repo", "churn.order": "slice", "churn.role": "implementer" },
});
write("get-child.json", { status: { state: "working" }, parent: "worker" });
write("get-free.json", { status: { state: "idle" } });
write("get-box_stray.json", { status: { state: "blocked" }, labels: { "churn.repo": "/repo", "churn.order": "gone" } });

const order: LineOrder = {
  order: "churn/slice", slug: "slice", title: "A slice", state: "open", reason: null, ownerAction: null, hold: null,
  mergeable: false, merge: null, mergeFailure: null, foreman: null, tasks: [],
};
const line = lineOf(
  [{ repo: "/repo", name: "churn", orders: [order] }],
  [],
  [[{ orderId: "churn/slice", repo: "/repo", featureId: "feature", featureTitle: "A feature", landing: 0 }]],
);

class Node {
  tag: string;
  className = "";
  hidden = false;
  children: (Node | string)[] = [];
  attributes = new Map<string, string>();
  constructor(tag: string) {
    this.tag = tag;
  }
  get textContent(): string {
    return this.children.map((child) => (typeof child === "string" ? child : child.textContent)).join("");
  }
  set textContent(value: string) {
    this.children = [String(value)];
  }
  set innerHTML(_: string) {
    throw new Error("innerHTML was set");
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  addEventListener() {}
  append(...children: (Node | string)[]) {
    this.children.push(...children);
  }
  replaceChildren(...children: Node[]) {
    this.children = children;
  }
  all(match: (node: Node) => boolean): Node[] {
    return this.children.flatMap((child) =>
      typeof child === "string" ? [] : [...(match(child) ? [child] : []), ...child.all(match)]);
  }
  tags(tag: string) {
    return this.all((node) => node.tag === tag);
  }
  querySelectorAll() {
    return this.all((node) => node.attributes.has("data-age"));
  }
}

/** Runs the script until its first refresh has ended. */
async function show(snapshot: object) {
  const floor = new Node("main");
  const stale = new Node("p");
  const clock = { now: NOW };
  const next = Promise.withResolvers<() => Promise<void>>();
  runInNewContext(readFileSync(new URL("../assets/dashboard/dashboard.js", import.meta.url), "utf8"), {
    document: {
      body: { dataset: { page: "floor" } },
      hidden: false,
      createElement: (tag: string) => new Node(tag),
      getElementById: (id: string) => (id === "floor" ? floor : stale),
      querySelector: () => ({ querySelectorAll: () => [], querySelector: () => ({ before() {} }) }),
      addEventListener() {},
    },
    Date: class extends Date {
      static now() {
        return clock.now;
      }
    },
    AbortController,
    fetch: async () => ({ ok: true, status: 200, json: async () => structuredClone(snapshot) }),
    setTimeout: next.resolve,
    clearTimeout() {},
  });
  const again = await next.promise;
  assert.equal(stale.textContent, "");
  return { floor, clock, again };
}

const floorOf = { at: new Date(NOW).toISOString(), roadmaps: [], warnings: [], needs: [], line, landed: [], allowance: [], next: [] };

test("the floor shows the live terminals of each machine", async () => {
  const problem = "The details of 1 of 5 terminals were not read.";
  let inventory = await readTerminals();
  // A loaded machine may miss the deadline.
  for (let tries = 0; tries < 5 && inventory.problems.join() !== problem; tries++) inventory = await readTerminals();
  const { floor, clock, again } = await show({ ...floorOf, terminals: linked(inventory, line) });

  assert.deepEqual(floor.tags("h2").map((node) => node.textContent), ["The line", "Terminals"]);
  assert.deepEqual(floor.all((node) => node.className === "notice").map((node) => node.textContent), [problem]);

  const [feature, ...machines] = floor.tags("article");
  assert.ok(feature!.getAttribute("id"));
  assert.deepEqual(
    machines.map((node) => [
      node.tags("h3")[0]!.textContent,
      ...node.all((child) => child.className === "meta")[0]!.tags("span").map((span) => span.textContent),
      node.textContent.includes("No live terminals."),
    ]),
    [
      ["This machine", "reachable", "3 live", "1 finished", false],
      ["box", "reachable", "1 live", "0 finished", false],
      ["idle", "reachable", "0 live", "0 finished", true],
      ["far", "needs sign-in", "counts unavailable: the machine is needs_login", false],
      ["down", "unreachable", "counts unavailable: the machine is unreachable", false],
      ["ghost", "reachability unknown", "1 live", "0 finished", false],
    ],
  );

  const rows = floor.tags("li").filter((node) => node.tags("code").length);
  const shown = (address: string) => rows.find((node) => node.tags("code")[0]!.textContent === address)!;
  const fields = (address: string) => shown(address).children.map((child) => (child as Node).textContent);
  assert.deepEqual(fields("worker"),
    ["worker", "worker", "claude", "~/work", "tab 1", "waiting for input (permission)", "running 2 h", "slice, implementer"]);
  assert.deepEqual(fields("child"),
    ["child", "child", "claude", "~/work", "working", "running 2 h", "started by worker"]);
  assert.deepEqual(fields("free"),
    ["free", INJECTED, "claude", "~/work", "idle", "running 2 h", "no work order or parent"]);
  assert.deepEqual(fields("box/stray"),
    ["box/stray", "box/stray", "claude", `${dir}/work`, "waiting for input", "running 2 h", "gone, role unknown"]);
  assert.deepEqual(fields("ghost/bare"), [
    "ghost/bare", "name unknown", "program unknown", "folder unknown", "status unknown", "age unknown",
    "work order and parent unknown",
  ]);

  assert.deepEqual(floor.tags("a").map((node) => [node.textContent, node.getAttribute("href")]),
    [["slice, implementer", `#${feature!.getAttribute("id")}`]]);
  assert.deepEqual(floor.tags("img"), []);

  const [time] = shown("worker").tags("time");
  clock.now += HOUR;
  await again();
  assert.equal(shown("worker").tags("time")[0], time);
  assert.equal(time!.textContent, "3 h");
});

test("a snapshot without terminals still draws the line", async () => {
  const { floor } = await show(floorOf);
  assert.deepEqual(floor.tags("h2").map((node) => node.textContent), ["The line"]);
  assert.equal(floor.tags("article").length, 1);
});
