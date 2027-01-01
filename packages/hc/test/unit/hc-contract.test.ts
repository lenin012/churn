import { test } from "node:test";
import assert from "node:assert/strict";
import { createHcStandIn } from "../support/stand-in.ts";
import { hcDriverCases } from "../support/driver-contract.ts";

for (const contract of hcDriverCases) {
  test(`stand-in: ${contract.name}`, async () => {
    const fixture = createHcStandIn();
    const forms = new Map<string, string>();
    await contract.run({
      driver: { ...fixture.driver, async run(request) { const terminal = await fixture.driver.run(request); forms.set(terminal.address, request.name); return terminal; }, async read(address, lines) { const text = await fixture.driver.read(address, lines); const inputs = fixture.calls.filter((c) => c.method === "sendWhileWorking" && c.terminal === address).map((c) => String(c.value)); return lines === 0 ? text + inputs.join("\n") : text; } },
      request: (name, command, keep) => ({ name, command, cwd: "/fixture", labels: { suite: "contract" }, env: {}, ...(keep && { keep }) }),
      async ready(address) { const call = fixture.calls.filter((c) => c.method === "run").find((c) => (c.value as { name: string }).name === forms.get(address)); const request = call?.value as { command: { line?: string } }; fixture.append(address, `${request.command.line ? "line-command" : "argv-command"}\nearlier\nready\n`); },
      async working(address) { fixture.status(address, { state: "working" }); },
      async blocked(address) { fixture.status(address, { state: "blocked" }, 1); },
      async finished(address) { fixture.finish(address); },
      async input(address, text) { const inputs = fixture.calls.filter((c) => c.method === "sendWhileWorking" && c.terminal === address); assert.ok(inputs.some((c) => c.value === text)); fixture.append(address, inputs.map((c) => `${c.value}\n`).join("")); },
      async keyResponse(address) { assert.ok(fixture.calls.some((c) => c.method === "keys" && c.terminal === address && JSON.stringify(c.value) === JSON.stringify(["g", "enter"]))); fixture.append(address, "key-response\n"); },
      async interrupted(address) { assert.ok(fixture.calls.some((c) => c.method === "interrupt" && c.terminal === address)); fixture.append(address, "interrupted\n"); },
    });
    await fixture.driver.close();
  });
}
