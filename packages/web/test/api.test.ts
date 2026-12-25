import assert from "node:assert/strict";
import test from "node:test";
import { commandSender, connectLive, type Connection, type LiveSocket } from "../src/api.ts";
import { shortcut } from "../src/keys.ts";
import { apply, emptyView } from "../src/state.ts";
import { recorded } from "./fixtures.ts";

test("a command keeps its id until the daemon answers", async () => {
  const ids: string[] = [];
  let lose = true;
  const send = commandSender(async (_path, init) => {
    ids.push(JSON.parse(String(init?.body)).id);
    if (lose) throw new Error("network");
    return Response.json({ ok: true });
  });
  const command = { type: "room.say", factory: "sf", text: "/ls" } as const;
  await assert.rejects(send(command));
  lose = false;
  await send(command);
  await send(command);
  assert.equal(ids[0], ids[1]);
  assert.notEqual(ids[1], ids[2]);
});

test("a lost connection is opened again and the new hello rebuilds the view", async () => {
  const sockets: LiveSocket[] = [];
  const statuses: Connection[] = [];
  let view = emptyView;
  const stop = connectLive({
    open: () => {
      const socket = { onopen: null, onmessage: null, onclose: null, close() {} } as LiveSocket;
      sockets.push(socket);
      return socket;
    },
    receive: (message) => (view = apply(view, message)),
    status: (status) => statuses.push(status),
    signedOut: async () => false,
    delayMs: 1,
  });
  const hello = () => sockets.at(-1)!.onmessage!.call(null as never, { data: JSON.stringify(recorded[0]) } as MessageEvent);
  hello();
  sockets[0]!.onclose!.call(null as never, {} as CloseEvent);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(sockets.length, 2);
  hello();
  assert.equal(view.generation, 2);
  assert.deepEqual(statuses, ["lost"]);
  stop();
});

test("shortcuts move and focus, and never fire while typing or with a modifier", () => {
  const press = (key: string, over = {}) =>
    shortcut({ key, typing: false, ctrlKey: false, metaKey: false, altKey: false, ...over });
  assert.deepEqual(["j", "k", "/", "a", "c", "Escape"].map((key) => press(key)), [
    "next", "previous", "write", "answer", "copy", "leave",
  ]);
  assert.equal(press("j", { typing: true }), undefined);
  assert.equal(press("Escape", { typing: true }), "leave");
  assert.equal(press("c", { metaKey: true }), undefined);
});
