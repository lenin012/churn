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
  const opted = await adapter.prepare({ ...request, role: { ...role, promptCacheTtl: "5m" } });
  const after = settings();

  assert.ok(!("promptCacheTtl" in before));
  assert.equal(after.promptCacheTtl, "5m");
  assert.deepEqual(after, { ...before, promptCacheTtl: "5m" });
  assert.deepEqual(opted.argv, unset.argv);
  assert.deepEqual(opted.env, unset.env);
});
