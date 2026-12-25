import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { launchAgent } from "../src/index.ts";
import { world } from "./helpers.ts";

test("the LaunchAgent", (t) => {
  t.assert.snapshot(
    launchAgent({
      node: "/opt/node/bin/node",
      script: "/checkout/packages/cli/src/main.ts",
      log: "/home/o/.local/state/software-factories/daemon.log",
      env: {
        PATH: "/opt/node/bin:/usr/bin:/a & b",
        SF_STATE_DIR: "/home/o/.local/state/software-factories",
        SF_CONFIG_DIR: "/home/o/.config/software-factories",
      },
    }),
  );
});

test("install --print shows it with this shell's PATH and writes nothing", async (t) => {
  const w = await world(t);
  const result = await w.sf(["daemon", "install", "--print"]);
  assert.equal(result.code, 0, result.stderr);
  assert.ok(result.stdout.includes(`<key>PATH</key><string>${w.env.PATH}</string>`), result.stdout);
  assert.ok(result.stdout.includes(`<key>SF_STATE_DIR</key><string>${w.state}</string>`));
  assert.ok(result.stdout.includes(`<key>HC_SESSION</key><string>${w.env.HC_SESSION}</string>`));
  assert.ok(!existsSync(join(w.home, "Library")));
});

test("install refuses a state directory with a space", async (t) => {
  const w = await world(t);
  const result = await w.sf(["daemon", "install", "--print"], { env: { ...w.env, SF_STATE_DIR: join(w.root, "a b") } });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /must not have a space/);
});
