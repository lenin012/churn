import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "./db.ts";

export type Event =
  | { kind: "input"; order: string; text: string; required?: string[] }
  | { kind: "ended"; order: string; result: string; proofs: Record<string, boolean>; text?: string }
  | { kind: "note"; order: string; text: string };

const ROLE = `You are the foreman. You act only through your tools, on the work order of the event.
A new work order: call start_attempt once. An ended attempt whose proofs all passed: call merge.
If merge is refused, call block with the reason. A note: call no tool.
Then answer in one short line.`;

// Nothing the role did not declare: no discovery of any kind, and only our three tools.
export const flags = (extension: string) => [
  "--no-extensions", "-e", extension,
  "--no-builtin-tools", "--tools", "start_attempt,block,merge",
  "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files", "--no-approve",
  "--offline",
  "--system-prompt", ROLE,
  "--append-system-prompt", "",
  "--model", process.env.FOREMAN_MODEL ?? "google-ai-ultra/gemini-3.5-flash-lite", "--thinking", "off",
];

function record(db: DatabaseSync, event: Event): string {
  if (event.kind === "input") {
    db.prepare("INSERT OR IGNORE INTO orders (id, goal) VALUES (?, ?)").run(event.order, event.text);
    for (const name of event.required ?? []) {
      db.prepare("INSERT OR IGNORE INTO proofs (order_id, name) VALUES (?, ?)").run(event.order, name);
    }
  }
  if (event.kind === "ended") {
    for (const [name, passed] of Object.entries(event.proofs)) {
      db.prepare("INSERT OR REPLACE INTO proofs (order_id, name, passed) VALUES (?, ?, ?)").run(event.order, name, passed ? 1 : 0);
    }
  }
  db.prepare("INSERT INTO events (order_id, body) VALUES (?, ?)").run(event.order, JSON.stringify(event));

  const { state } = db.prepare("SELECT state FROM orders WHERE id = ?").get(event.order) as { state: string };
  const proofs = db.prepare("SELECT name, passed FROM proofs WHERE order_id = ?").all(event.order);
  const shown = proofs.map((p) => `${p.name}=${p.passed === null ? "missing" : p.passed ? "passed" : "failed"}`);
  const head =
    event.kind === "input" ? `Owner asks for new work: ${event.text}`
    : event.kind === "ended" ? `The attempt ended with result ${event.result}. ${event.text ?? ""}`
    : `Note: ${event.text}`;
  return `Work order ${event.order} (${state}). Proofs: ${shown.join(", ") || "none"}.\n${head}`;
}

export async function wake(home: string, event: Event) {
  const started = Date.now();
  // One wake per work order. The lock is a SQLite write transaction, so a killed wake cannot leave it behind.
  mkdirSync(join(home, "locks"), { recursive: true });
  const lock = new DatabaseSync(join(home, "locks", `${event.order}.sqlite`), { timeout: 120_000 });
  if (!process.env.FOREMAN_NO_LOCK) lock.exec("BEGIN IMMEDIATE");
  const db = openDb(home);
  const prompt = record(db, event);

  const args = [
    "--mode", "json", "-p",
    ...flags(join(import.meta.dirname, "foreman.ts")),
    ...(process.env.FOREMAN_PROBE ? ["-e", join(import.meta.dirname, "probe.ts")] : []),
    "--agent-dir", join(home, "agent"),
    "--session-dir", join(home, "sessions"),
    "--session-id", event.order,
    prompt,
  ];
  const child = spawn("pi", args, {
    cwd: home,
    env: { ...process.env, FOREMAN_HOME: home, FOREMAN_ORDER: event.order },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  const exit = await new Promise<number | string>((done) => child.on("close", (code, signal) => done(code ?? signal!)));
  lock.close();

  const name = `${Date.now()}-${event.order}`;
  mkdirSync(join(home, "output"), { recursive: true });
  writeFileSync(join(home, "output", `${name}.jsonl`), stdout);

  const records = stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const answers = records.filter((r) => r.type === "message_end" && r.message.role === "assistant").map((r) => r.message);
  const calls = records
    .filter((r) => r.type === "tool_execution_end")
    .map((r) => ({
      tool: r.toolName,
      args: records.find((s) => s.type === "tool_execution_start" && s.toolCallId === r.toolCallId)?.args,
      result: r.result.content[0]?.text,
      isError: r.isError,
    }));
  const last = answers.at(-1);
  const summary = {
    prompt,
    exit,
    ms: Date.now() - started,
    modelCalls: answers.length,
    calls,
    stopReason: last?.stopReason,
    error: last?.errorMessage,
    text: last?.content.filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join(""),
    input: answers.reduce((n, m) => n + m.usage.input + m.usage.cacheRead, 0),
    output: answers.reduce((n, m) => n + m.usage.output, 0),
    cost: answers.reduce((n, m) => n + m.usage.cost.total, 0),
    compactions: records.filter((r) => r.type === "compaction_end").map((r) => r.reason),
    stderr: stderr.trim().slice(0, 600),
  };
  appendFileSync(join(import.meta.dirname, "run", "calls.log"), `${home.split("/").at(-1)} ${answers.length + summary.compactions.length}\n`);
  return summary;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [home, event] = process.argv.slice(2);
  const summary = await wake(home, JSON.parse(event));
  console.log(JSON.stringify(summary));
  process.exitCode = summary.exit === 0 && summary.stopReason !== "error" ? 0 : 1;
}
