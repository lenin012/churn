import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import test from "node:test";
import { commands } from "../src/index.ts";
import { read, world } from "./helpers.ts";

test("a worker is refused every command but report, before the token is read or the daemon called", async (t) => {
  const w = await world(t);
  let requests = 0;
  const server = createServer((_request, response) => {
    requests++;
    response.end("{}");
  });
  await new Promise<void>((done) => server.listen(w.port, "127.0.0.1", done));
  t.after(() => void server.close());
  writeFileSync(join(w.state, "daemon.lock"), `${process.pid}\n`);
  mkdirSync(join(w.state, "token")); // reading it would fail with another message
  const before = read(join(w.config, "config.yaml"));

  const names = [...Object.keys(commands).filter((name) => name !== "report"), "a-later-command", "help"];
  for (const name of names) {
    const result = await w.sf([...name.split(" "), "sf-1", "merge"], { env: { ...w.env, SF_WORKER: "1" } });
    assert.equal(result.code, 1, name);
    assert.equal(result.stderr, "sf: a worker may only run `sf report`; everything else is the owner's\n", name);
    assert.equal(result.stdout, "", name);
  }
  assert.equal(requests, 0);
  assert.equal(read(join(w.config, "config.yaml")), before);
  assert.ok(!existsSync(join(w.home, "Library")));
});
