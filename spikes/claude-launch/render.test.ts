import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { render, type Role } from "./render.ts";

const role: Role = {
  model: "haiku",
  permissionMode: "dontAsk",
  allow: ["Bash(./allowed.sh)", "mcp__spike__spike_ping"],
  deny: ["Bash(./denied.sh)"],
  mcpServers: { spike: { command: "node", args: ["/abs/mcp-server.mjs"] } },
  skillsDir: "/abs/plugin",
  instructions: "End every reply with ROLE-OK.\n",
  sessionId: "11111111-2222-4333-8444-555555555555",
  task: "--not-a-flag",
};

test("renders the role files and the hc run argv", () => {
  const dir = mkdtempSync(join(tmpdir(), "render-"));
  const argv = render(role, dir);
  const read = (name: string) => readFileSync(join(dir, name), "utf8");

  assert.deepEqual(JSON.parse(read("settings.json")), {
    permissions: { allow: role.allow, deny: role.deny },
    autoMemoryEnabled: false,
    disableBundledSkills: true,
    env: { CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" },
  });
  assert.deepEqual(JSON.parse(read("mcp.json")), { mcpServers: role.mcpServers });
  assert.equal(read("instructions.md"), role.instructions);
  assert.deepEqual(argv, [
    "claude",
    "--model", "haiku",
    "--permission-mode", "dontAsk",
    "--session-id", role.sessionId,
    "--setting-sources", "",
    "--settings", join(dir, "settings.json"),
    "--mcp-config", join(dir, "mcp.json"),
    "--strict-mcp-config",
    "--append-system-prompt-file", join(dir, "instructions.md"),
    "--plugin-dir", "/abs/plugin",
    "--", "--not-a-flag",
  ]);
});

test("omits --plugin-dir without a skills directory", () => {
  const dir = mkdtempSync(join(tmpdir(), "render-"));
  assert.ok(!render({ ...role, skillsDir: undefined }, dir).includes("--plugin-dir"));
});
