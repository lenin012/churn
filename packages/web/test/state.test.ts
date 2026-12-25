import assert from "node:assert/strict";
import test from "node:test";
import { apply, emptyView, heading, neighbor, sortedItems, type Update, type View } from "../src/state.ts";
import { describe } from "../src/timeline.ts";
import { blocked, factory, gated, hostile, item, recorded, running, started } from "./fixtures.ts";

const replay = (updates: Update[], from: View = emptyView) => updates.reduce(apply, from);

test("recorded messages build the view", () => {
  const view = replay(recorded);
  assert.equal(view.generation, 1);
  assert.deepEqual(Object.keys(view.factories), ["sf"]);
  assert.equal(view.entries.sf?.[0]?.text, "sf-1 needs you");
  assert.equal(view.entries["sf-4"]?.length, 1);
  assert.equal(view.events["sf-4"]?.length, 1);
  assert.equal(heading(view.directions["sf-4"]), "add the --json flag");
});

test("items needing the owner come first, longest waiting on top, closed last", () => {
  const ids = sortedItems(replay(recorded)).map((entry) => entry.id);
  assert.deepEqual(ids, ["sf-1", "sf-2", "sf-3", "sf-4", "sf-5"]);
});

test("item and factory messages replace what is known", () => {
  const view = replay([
    ...recorded,
    { type: "item", item: { ...gated, status: "merging", attention: undefined } },
    { type: "item", item: item("sf-6") },
    { type: "factory", factory: { ...factory, foreman: true } },
  ]);
  assert.equal(view.items["sf-1"]?.attention, undefined);
  assert.ok(view.items["sf-6"]);
  assert.equal(view.factories.sf?.foreman, true);
});

test("a new hello drops what was fetched before the reconnect", () => {
  const view = replay([...recorded, { type: "hello", state: { factories: [factory], items: [blocked] } }]);
  assert.equal(view.generation, 2);
  assert.deepEqual(Object.keys(view.items), ["sf-3"]);
  assert.deepEqual([view.entries, view.events, view.directions, view.attach], [{}, {}, {}, {}]);
});

test("fetched and live events merge by key, in time order", () => {
  const later = { ...started, key: "later", at: "2026-12-25T10:02:00.000Z" };
  const view = replay([
    { type: "event", item: "sf-4", event: later },
    { type: "event", item: "sf-4", event: started },
    { type: "events", item: "sf-4", events: [started, later] },
  ]);
  assert.deepEqual(view.events["sf-4"]?.map((event) => event.key), [started.key, "later"]);
});

test("fetched room entries merge with live ones, and keep those about items", () => {
  const view = replay([
    ...recorded,
    {
      type: "entries",
      factory: "sf",
      entries: [
        { id: 1, at: "2026-12-25T10:00:00.000Z", from: "daemon", text: "sf-1 needs you" },
        { id: 2, at: "2026-12-25T10:03:00.000Z", from: "owner", text: "/ls" },
        { id: 3, at: "2026-12-25T10:04:00.000Z", from: "owner", text: "in a thread", item: "sf-4" },
      ],
    },
  ]);
  assert.deepEqual(view.entries.sf?.map((entry) => entry.text), ["sf-1 needs you", hostile, "/ls", "in a thread"]);
});

test("an item response sets thread, direction and attach, and does not undo a newer item", () => {
  const newer = { ...running, status: "checking" as const, updatedAt: "2026-12-25T11:00:00.000Z" };
  const view = replay([
    ...recorded,
    { type: "item", item: newer },
    {
      type: "details",
      response: {
        item: running,
        entries: [{ id: 2, at: "2026-12-25T10:02:00.000Z", from: "owner", text: "go on", item: "sf-4" }],
        attach: "hc attach sf-4-implement",
      },
    },
  ]);
  assert.equal(view.items["sf-4"]?.status, "checking");
  assert.equal(view.entries["sf-4"]?.length, 2);
  assert.equal(view.attach["sf-4"], "hc attach sf-4-implement");
  assert.equal(view.directions["sf-4"], undefined);
});

test("j and k walk the rooms and then the items, and stop at the ends", () => {
  const view = replay(recorded);
  const room = { factory: "sf" };
  assert.deepEqual(neighbor(view, room, 1), { factory: "sf", item: "sf-1" });
  assert.deepEqual(neighbor(view, { factory: "sf", item: "sf-1" }, -1), room);
  assert.deepEqual(neighbor(view, room, -1), room);
});

test("an unconfirmed message is named as such in the timeline", () => {
  const text = describe({ ...started, type: "message", from: "owner", to: "worker", text: "stop", delivery: "unconfirmed" });
  assert.equal(text, "owner to worker, delivery not confirmed: stop");
});
