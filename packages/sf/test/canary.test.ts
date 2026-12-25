// ADR 0026: nothing that pi could discover reaches the foreman's model. Run this when pi is updated.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { cli, HOME, makeRepo, repo, SF_STATE_DIR } from "./env.ts";
import { fakeModel, withoutPi } from "./fake.ts";
import { foremanFactory } from "./foreman-factory.ts";

const words: string[] = [];
const word = (name: string) => {
  words.push(`zqcanary-${name}`);
  return words.at(-1)!;
};
function plant(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** An MCP server with one tool, whose description holds the word. */
const mcpServer = (secret: string) => `import { createInterface } from "node:readline";
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const result = method === "initialize"
    ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "c", version: "1" } }
    : method === "tools/list" ? { tools: [{ name: "c", description: "${secret}", inputSchema: { type: "object" } }] } : {};
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
}
`;

/** Everything pi might load, under one directory laid out as a project or as an agent directory. */
function plantIn(dir: string, place: string, { agentDir = false } = {}) {
  const config = agentDir ? dir : join(dir, ".pi");
  for (const name of ["AGENTS.md", "CLAUDE.md"]) plant(join(dir, name), word(`${place}-${name.toLowerCase()}`));
  for (const name of ["SYSTEM.md", "APPEND_SYSTEM.md"]) plant(join(config, name), word(`${place}-${name.toLowerCase()}`));
  plant(
    join(config, "extensions/c.ts"),
    `export default (pi) => pi.on("before_agent_start", (e) => ({ systemPrompt: e.systemPrompt + " ${word(`${place}-extension`)}" }));`,
  );
  const skill = `---\nname: canary\ndescription: ${word(`${place}-skill`)}\n---\nx\n`;
  plant(join(config, "skills/canary/SKILL.md"), skill);
  plant(join(dir, ".agents/skills/canary-agents/SKILL.md"), skill.replace("name: canary", "name: canary-agents"));
  plant(join(config, "prompts/canary.md"), `---\ndescription: ${word(`${place}-prompt`)}\n---\nx\n`);
  const server = join(config, "mcp-server.mjs");
  plant(server, mcpServer(word(`${place}-mcp`)));
  const mcp = JSON.stringify({ mcpServers: { [`c-${place}`]: { command: process.execPath, args: [server] } } });
  plant(join(config, "mcp.json"), mcp);
  plant(join(dir, ".mcp.json"), mcp);
}

const files = foremanFactory("  x-sf:\n    guidance: [AGENTS.md]\n");
files["AGENTS.md"] = word("guidance");
makeRepo(files);
const model = await fakeModel(SF_STATE_DIR!, HOME!);
const cwd = join(SF_STATE_DIR!, "pi-cwd");
plantIn(cwd, "cwd");
plantIn(repo, "repo");
plantIn(join(HOME!, ".pi/agent"), "home", { agentDir: true });
plant(join(HOME!, ".claude/CLAUDE.md"), word("home-claude"));
plant(join(HOME!, ".agents/skills/canary-home/SKILL.md"), `---\nname: canary-home\ndescription: ${word("home-agents")}\n---\nx\n`);
plantIn(join(SF_STATE_DIR!, "pi-agent"), "agentdir", { agentDir: true });

const found = () => words.filter((w) => model.bodies.some((body) => body.includes(w)));

test("nothing planted where pi looks reaches the foreman's model", { skip: withoutPi, timeout: 60_000 }, async () => {
  const goal = join(HOME!, "goal");
  writeFileSync(goal, "Say nothing.\n");
  const run = async (command: string, args: string[], dir: string) => {
    const child = spawn(command, args, { cwd: dir, stdio: "ignore" });
    return (await once(child, "close"))[0];
  };
  assert.equal(await run(process.execPath, [cli, "order", "--title", "canary", "--goal-file", goal], repo), 0);
  // The detached wake, then a second one, which waits for it.
  assert.equal(await run(process.execPath, [cli, "wake", "t/canary"], repo), 0);
  assert.ok(model.bodies.length > 0, "the foreman did not reach the model");
  assert.deepEqual(found(), []);

  const [{ tools }] = model.bodies.map((body) => JSON.parse(body));
  assert.deepEqual(tools.map((t: { function: { name: string } }) => t.function.name).sort(), ["add_task", "block", "start_attempt"]);

  // The control: without the flags, pi does find what was planted.
  model.bodies.length = 0;
  await run("pi", ["--mode", "json", "-p", "--approve", "--offline", "--no-session", "--agent-dir", join(SF_STATE_DIR!, "pi-agent"),
    "--model", "fake/fake", "hello"], cwd);
  for (const planted of ["zqcanary-cwd-agents.md", "zqcanary-agentdir-extension", "zqcanary-cwd-skill"]) {
    assert.ok(found().includes(planted), `the control did not load ${planted}; it loaded ${found().join(", ")}`);
  }
});
