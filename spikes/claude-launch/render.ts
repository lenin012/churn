import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export type Role = {
  model: string;
  permissionMode: "auto" | "acceptEdits" | "dontAsk" | "manual" | "plan";
  allow: string[];
  deny: string[];
  mcpServers: Record<string, unknown>;
  skillsDir?: string; // a plugin directory: <skillsDir>/skills/<name>/SKILL.md
  instructions: string;
  sessionId: string;
  task: string;
};

export function render(role: Role, outDir: string): string[] {
  const dir = resolve(outDir);
  mkdirSync(dir, { recursive: true });
  const write = (name: string, body: string) => {
    const path = join(dir, name);
    writeFileSync(path, body);
    return path;
  };
  const settings = write(
    "settings.json",
    JSON.stringify(
      {
        permissions: { allow: role.allow, deny: role.deny },
        autoMemoryEnabled: false,
        disableBundledSkills: true,
        env: { CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" },
      },
      null,
      2,
    ),
  );
  const mcp = write("mcp.json", JSON.stringify({ mcpServers: role.mcpServers }, null, 2));
  const instructions = write("instructions.md", role.instructions);

  return [
    "claude",
    "--model", role.model,
    "--permission-mode", role.permissionMode,
    "--session-id", role.sessionId,
    "--setting-sources", "",
    "--settings", settings,
    "--mcp-config", mcp,
    "--strict-mcp-config",
    "--append-system-prompt-file", instructions,
    ...(role.skillsDir ? ["--plugin-dir", resolve(role.skillsDir)] : []),
    // --mcp-config takes several values, so "--" keeps the task from being read as one.
    "--",
    role.task,
  ];
}
