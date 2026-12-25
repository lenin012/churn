import { PROMPT_KEYS, type Command } from "@sf/contracts";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { render } from "preact";
import { Layout } from "../src/app.tsx";
import { apply, emptyView, type Selection } from "../src/state.ts";
import { Detail } from "../src/views/detail.tsx";
import { container, type Node } from "./dom.ts";
import { direction, hostile, recorded, started } from "./fixtures.ts";

const view = recorded.reduce(apply, emptyView);
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

function screen(selected: Selection, accept = true) {
  const sent: Command[] = [];
  const chosen: Selection[] = [];
  const root = container();
  render(
    <Layout
      view={view}
      selected={selected}
      notice={undefined}
      select={(selection) => chosen.push(selection)}
      act={async (command) => (sent.push(command), accept)}
    />,
    root,
  );
  return { root, sent, chosen };
}

const find = (root: Node, name: string, text?: string) => {
  const node = root.all().find((entry) => entry.localName === name && (text === undefined || entry.text === text));
  assert.ok(node, `no <${name}> ${text ?? ""}`);
  return node;
};

test("terminal and agent text is rendered as text", () => {
  const detail = container();
  render(
    <Detail item={view.items["sf-4"]!} events={[{ v: 1, at: started.at, key: "hostile", type: "item.created", title: hostile }]} direction={direction} attach={undefined} />,
    detail,
  );
  for (const root of [detail, screen({ factory: "sf" }).root, screen({ factory: "sf", item: "sf-4" }).root]) {
    assert.ok(root.text.includes(hostile));
    assert.equal(root.all().some((node) => node.localName === "img" || node.localName === "script"), false);
  }
});

test("no source file writes HTML", () => {
  const sources = readdirSync(new URL("../src", import.meta.url), { recursive: true, encoding: "utf8" })
    .filter((name) => /\.tsx?$/.test(name))
    .map((name) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8"));
  assert.ok(sources.length > 5);
  for (const source of sources) assert.doesNotMatch(source, /innerHTML|dangerouslySetInnerHTML|insertAdjacentHTML/i);
});

test("everything clickable is a native control, so the keyboard reaches it", () => {
  const detail = container();
  render(<Detail item={view.items["sf-4"]!} events={[]} direction={direction} attach="hc attach sf-4" />, detail);
  const roots = [detail, screen({ factory: "sf" }).root, screen({ factory: "sf", item: "sf-4" }).root];
  const clickable = roots.flatMap((root) => root.all()).filter((node) => node.listeners.click);
  assert.ok(clickable.length > 10);
  assert.deepEqual([...new Set(clickable.map((node) => node.localName))], ["button"]);
});

test("the room shows everything that needs the owner, answered in one click", async () => {
  const { root, sent, chosen } = screen({ factory: "sf" });
  find(root, "button", "merge").fire("click");
  find(root, "button", "enter").fire("click");
  find(root, "button", "retry").fire("click");
  find(root, "button", "open sf-2: title of sf-2").fire("click");
  await settle();
  assert.deepEqual(sent, [
    { type: "gate.answer", item: "sf-1", key: "review/1/merge", answer: "merge" },
    { type: "prompt.answer", item: "sf-2", run: "sf-2/implement/1", key: "p1", keys: ["enter"] },
    { type: "item.control", item: "sf-3", control: { type: "retry" } },
  ]);
  assert.deepEqual(chosen, [{ factory: "sf", item: "sf-2" }]);
  assert.ok(root.text.includes("Changes protected paths: .factory/factory.yaml"));
});

test("a gate note and typed keys are sent with the answer", async () => {
  const { root, sent } = screen({ factory: "sf" });
  const note = root.all().find((node) => node.attributes["aria-label"] === "Note (optional)")!;
  note.fire("input", { currentTarget: { value: "keep the table output" } });
  const keys = root.all().find((node) => node.attributes["aria-label"]?.startsWith("Other keys"))!;
  keys.fire("input", { currentTarget: { value: "down  enter" } });
  await settle();
  find(root, "button", "revise").fire("click");
  find(root, "form").fire("submit");
  await settle();
  assert.deepEqual(sent, [
    { type: "gate.answer", item: "sf-1", key: "review/1/merge", answer: "revise", note: "keep the table output" },
    { type: "prompt.answer", item: "sf-2", run: "sf-2/implement/1", key: "p1", keys: ["down", "enter"] },
  ]);
});

test("only keys in PROMPT_KEYS are offered or sent", async () => {
  const { root, sent } = screen({ factory: "sf" });
  const prompt = root.all().find((node) => node.localName === "section" && node.text.includes("sf-2/implement/1"))!;
  const offered = prompt.all().filter((node) => node.localName === "button").map((node) => node.text);
  assert.ok(offered.length > 0);
  assert.deepEqual(offered.filter((key) => !PROMPT_KEYS.includes(key)), []);
  const keys = root.all().find((node) => node.attributes["aria-label"]?.startsWith("Other keys"))!;
  keys.fire("input", { currentTarget: { value: "down ctrl-c" } });
  await settle();
  find(root, "form").fire("submit");
  await settle();
  assert.deepEqual(sent, []);
  assert.ok(root.text.includes("Cannot send ctrl-c."));
});

test("keys typed for one prompt are not sent with the next", async () => {
  const sent: Command[] = [];
  const root = container();
  const show = (key: string) => {
    const prompting = view.items["sf-2"]!;
    const next = apply(view, { type: "item", item: { ...prompting, attention: { ...prompting.attention!, key } as never } });
    render(
      <Layout view={next} selected={{ factory: "sf" }} notice={undefined} select={() => {}} act={async (c) => (sent.push(c), true)} />,
      root,
    );
  };
  show("p1");
  const keys = () => root.all().find((node) => node.attributes["aria-label"]?.startsWith("Other keys"))!;
  keys().fire("input", { currentTarget: { value: "enter" } });
  await settle();
  show("p2");
  await settle();
  find(root, "form").fire("submit");
  await settle();
  assert.deepEqual(sent, []);
});

test("a note typed for one gate is not sent with the next", async () => {
  const sent: Command[] = [];
  const root = container();
  const show = (key: string) => {
    const gate = view.items["sf-1"]!;
    const next = apply(view, { type: "item", item: { ...gate, attention: { ...gate.attention!, kind: "gate", key } as never } });
    render(
      <Layout view={next} selected={{ factory: "sf" }} notice={undefined} select={() => {}} act={async (c) => (sent.push(c), true)} />,
      root,
    );
  };
  show("review/1/merge");
  root.all().find((node) => node.attributes["aria-label"] === "Note (optional)")!.fire("input", { currentTarget: { value: "old" } });
  await settle();
  show("review/2/merge");
  await settle();
  find(root, "button", "merge").fire("click");
  assert.deepEqual(sent, [{ type: "gate.answer", item: "sf-1", key: "review/2/merge", answer: "merge" }]);
});

test("Enter sends a message, Shift+Enter does not, and a refused message stays in the box", async () => {
  for (const [selected, expected] of [
    [{ factory: "sf" }, { type: "room.say", factory: "sf", text: "/work add a flag" }],
    [{ factory: "sf", item: "sf-4" }, { type: "room.say", factory: "sf", item: "sf-4", text: "/work add a flag" }],
  ] as const) {
    const { root, sent } = screen(selected, false);
    const box = find(root, "textarea");
    box.fire("input", { currentTarget: { value: "/work add a flag" } });
    await settle();
    box.fire("keydown", { key: "Enter", shiftKey: true });
    assert.equal(sent.length, 0);
    box.fire("keydown", { key: "Enter" });
    await settle();
    assert.deepEqual(sent, [expected]);
    assert.equal((box as unknown as { value?: string }).value ?? box.attributes.value, "/work add a flag");
  }
});

test("a thread has the item controls and the sidebar selects by button", async () => {
  const { root, sent, chosen } = screen({ factory: "sf", item: "sf-4" });
  find(root, "button", "pause").fire("click");
  find(root, "button", "retry").fire("click");
  root.all().find((node) => node.localName === "button" && node.text.startsWith("sf-1 "))!.fire("click");
  await settle();
  assert.deepEqual(sent, [
    { type: "item.control", item: "sf-4", control: { type: "pause" } },
    { type: "item.control", item: "sf-4", control: { type: "retry" } },
  ]);
  assert.deepEqual(chosen, [{ factory: "sf", item: "sf-1" }]);
});

test("checks and diff fetch their text when opened, and the attach command is shown", async () => {
  const asked: string[] = [];
  const root = container();
  render(
    <Detail
      item={view.items["sf-4"]!}
      events={[]}
      direction={undefined}
      attach="hc attach sf-4-implement"
      load={async (path) => (asked.push(path), "+added line")}
    />,
    root,
  );
  for (const details of root.all().filter((node) => node.localName === "details")) {
    details.fire("toggle", { currentTarget: { open: true } });
  }
  await settle();
  assert.deepEqual(asked, ["/api/items/sf-4/checks/1/test", "/api/items/sf-4/diff"]);
  assert.ok(root.text.includes("hc attach sf-4-implement"));
  assert.ok(root.text.includes("+added line"));
  assert.ok(!root.text.includes("Direction"));
});
