import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { Role } from "@churn/contracts";
import { sandbox } from "../helpers.ts";

const role: Role = {
  name: "planner",
  kind: "spec",
  instructions: "Plan.",
  harness: { type: "claude-code", model: "opus" },
  guidance: [],
  secrets: [],
  permissions: { access: "read", unlisted: "deny", allow: [], deny: [] },
  limits: { minutes: 60 },
  mcpServers: {},
  skills: [],
  setupCommands: [],
  hooks: [],
};

test("a role's prompt cache request reaches only the launch settings", async () => {
  const { request, adapter } = sandbox(role);
  const settings = () => JSON.parse(readFileSync(join(request.runDir, "settings.json"), "utf8"));

  const unset = await adapter.prepare(request);
  const before = settings();
  assert.ok(!("promptCacheTtl" in before));

  for (const promptCacheTtl of ["5m", "1h"] as const) {
    const opted = await adapter.prepare({ ...request, role: { ...role, promptCacheTtl } });
    const after = settings();
    assert.equal(after.promptCacheTtl, promptCacheTtl);
    assert.deepEqual(after, { ...before, promptCacheTtl });
    assert.deepEqual(opted.argv, unset.argv);
    assert.deepEqual(opted.env, unset.env);
  }
});
