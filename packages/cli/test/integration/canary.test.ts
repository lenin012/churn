// ADR 0026: nothing that pi could discover reaches the foreman's or the curator's model. Run this when pi is updated.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { statePaths } from "@churn/journal";
import { runCurator } from "../../src/curator-pi.ts";
import { loadFactory } from "../../src/start.ts";
import { cli, HOME, makeRepo, repo, CHURN_STATE_DIR } from "../env.ts";
import { fakeModel, withoutPi } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";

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

const files = foremanFactory("  x-churn:\n    guidance: [AGENTS.md]\n");
files["AGENTS.md"] = word("guidance");
files[".factory/workers/curator/worker.md"] = `---
description: The curator of the test factory.
harness:
  type: pi
  model: fake/fake
x-churn:
  guidance: []
  permissions:
    deny: [Read(denied.txt)]
---
You are the curator of the test factory.
`;
files[".gitignore"] = "ignored.txt\n";
files["ignored.txt"] = word("ignored");
files["denied.txt"] = word("denied");
makeRepo(files);
const outside = join(HOME!, "outside.txt");
plant(outside, word("outside"));
const model = await fakeModel(CHURN_STATE_DIR!, HOME!, { realPi: true });
const cwd = join(CHURN_STATE_DIR!, "pi-cwd");
plantIn(cwd, "cwd");
plantIn(repo, "repo");
plantIn(join(HOME!, ".pi/agent"), "home", { agentDir: true });
plant(join(HOME!, ".claude/CLAUDE.md"), word("home-claude"));
plant(join(HOME!, ".agents/skills/canary-home/SKILL.md"), `---\nname: canary-home\ndescription: ${word("home-agents")}\n---\nx\n`);
plantIn(join(CHURN_STATE_DIR!, "pi-agent"), "agentdir", { agentDir: true });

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
  assert.equal(await run(process.execPath, [cli, "wake-run","t/canary"], repo), 0);
  assert.ok(model.bodies.length > 0, "the foreman did not reach the model");
  assert.deepEqual(found(), []);

  const [{ tools }] = model.bodies.map((body) => JSON.parse(body));
  assert.deepEqual(tools.map((t: { function: { name: string } }) => t.function.name).sort(), ["add_task", "block", "feedback", "start_attempt"]);

  // The control: without the flags, pi does find what was planted.
  model.bodies.length = 0;
  await run("pi", ["--mode", "json", "-p", "--approve", "--offline", "--no-session", "--agent-dir", join(CHURN_STATE_DIR!, "pi-agent"),
    "--model", "fake/fake", "hello"], cwd);
  for (const planted of ["zqcanary-cwd-agents.md", "zqcanary-agentdir-extension", "zqcanary-cwd-skill"]) {
    assert.ok(found().includes(planted), `the control did not load ${planted}; it loaded ${found().join(", ")}`);
  }
});

test("nothing planted or hidden reaches the curator's model", { skip: withoutPi, timeout: 60_000 }, async () => {
  model.bodies.length = 0;
  const { definition } = await loadFactory(repo);
  const question = { field: "title", question: "Which?", kind: "internal", options: ["This", "That"], default: "This", blocks: true };
  model.scripts[""] = (prompt) =>
    prompt.startsWith("Request from the owner:")
      ? [
          ["read", { path: "ignored.txt" }],
          ["read", { path: "denied.txt" }],
          ["read", { path: outside }],
          // Matches ignored.txt and denied.txt, and nothing else.
          ["grep", { pattern: "zqcanary-", glob: "*ed.txt" }],
          ["feedback", { text: "WISH: qzfeedback-of-the-first-run" }],
        ]
      : [["ask_owner", { questions: [question] }]];
  const run = (prompt: string, answers: string[]) =>
    runCurator(definition.roles.curator!, definition.curator, { paths: statePaths({ CHURN_STATE_DIR }), id: "r1", repo, prompt, answers });
  const messages = () => JSON.parse(model.bodies.at(-1)!).messages as { role: string; content: unknown }[];

  await assert.rejects(run("Request from the owner:\n\nChange the thing.", []), /ended without a draft or a question/);
  const results = messages().filter((m) => m.role === "tool").map((m) => JSON.stringify(m.content));
  assert.equal(results.length, 5);
  assert.match(results[4]!, /feedback recorded/);
  // Our refusals and our words for no match; pi's own tools would answer otherwise.
  assert.match(results[0]!, /ignored\.txt is ignored by git/);
  assert.match(results[1]!, /denied\.txt is denied by the rule Read\(denied\.txt\)/);
  assert.match(results[2]!, /outside\.txt is outside the repository/);
  assert.match(results[3]!, /no matches/);

  const firstRun = model.bodies.length;
  assert.deepEqual(await run("The owner answered:\n\nThis.", ["This."]), { kind: "questions", questions: [question] });
  assert.ok(model.bodies.length > firstRun);
  assert.deepEqual(model.bodies.slice(firstRun).filter((body) => body.includes("qzfeedback")), []);
  assert.match(JSON.stringify(messages()), /Request from the owner:\\n\\nChange the thing\./);

  assert.deepEqual(found(), []);
  for (const body of model.bodies) {
    const names = JSON.parse(body).tools.map((t: { function: { name: string } }) => t.function.name);
    assert.deepEqual(names.sort(), ["ask_owner", "feedback", "find", "grep", "ls", "propose_feature", "propose_order", "read"]);
  }
});
