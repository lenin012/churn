import { test } from "node:test";
import assert from "node:assert/strict";
import { createHcStandIn } from "../support/stand-in.ts";
import { hcDriverCases } from "../support/driver-contract.ts";

for (const contract of hcDriverCases) {
  test(`stand-in: ${contract.name}`, async () => {
    const fixture = createHcStandIn();
    await contract.run({
      driver: fixture.driver,
      request: (name, command, keep) => ({ name, command, cwd: "/fixture", labels: { suite: "contract" }, env: {}, ...(keep && { keep }) }),
      async ready(address) { fixture.append(address, "earlier\nready\n"); },
      async working(address) { fixture.status(address, { state: "working" }); },
      async blocked(address) { fixture.status(address, { state: "blocked" }, 1); },
      async finished(address) { fixture.finish(address); },
      async input(address, text) { assert.ok(fixture.calls.some((c) => c.method === "sendWhileWorking" && c.terminal === address && c.value === text)); fixture.append(address, `${text}\n`); },
      async keyResponse(address) { assert.ok(fixture.calls.some((c) => c.method === "keys" && c.terminal === address)); fixture.append(address, "key-response\n"); },
      async interrupted(address) { assert.ok(fixture.calls.some((c) => c.method === "interrupt" && c.terminal === address)); fixture.append(address, "interrupted\n"); },
    });
    await fixture.driver.close();
  });
}
