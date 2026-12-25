import { spawnSync, execFileSync } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const root = import.meta.dirname;
export const work = join(root, "work");
export const cheap = "gemini-helium-low";
export const file = (name) => join(root, name);

/** A fresh directory with its own .git, so agy stops reading AGENTS.md and .agents/ above it. */
export function workspace(name, { hooks } = {}) {
  const dir = join(work, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, ".agents/agents"), { recursive: true });
  execFileSync("git", ["init", "-q", dir]);
  copyFileSync(file("agent/foreman.md"), join(dir, ".agents/agents/foreman.md"));
  if (hooks) writeFileSync(join(dir, ".agents/hooks.json"), JSON.stringify(hooks, null, 2));
  return dir;
}

/** Runs agy once. Conversation ids go to work/conversations.txt so cleanup.mjs removes only ours. */
export function agy(cwd, args) {
  const started = Date.now();
  const r = spawnSync("agy", args, { cwd, input: "", encoding: "utf8", timeout: 300_000 });
  const ms = Date.now() - started;
  const events = r.stdout.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
  const out = events.find((e) => e.event === "result")?.result ?? events.at(-1);
  if (out?.conversation_id) appendFileSync(join(work, "conversations.txt"), `${out.conversation_id}\n`);
  const shown = args.map((a) => (/[^\w./:=-]/.test(a) ? `'${a.replaceAll(root, ".")}'` : a.replaceAll(root, ".")));
  console.log(`\n$ agy ${shown.join(" ")}\nexit=${r.status} wall=${ms}ms`);
  if (r.stderr.trim()) console.log(`stderr: ${r.stderr.trim().slice(0, 600)}`);
  return { code: r.status, ms, stdout: r.stdout, stderr: r.stderr, events, out };
}

export const decide = (cwd, prompt, extra = [], model = cheap) =>
  agy(cwd, ["-p", prompt, "--model", model, "--agent", "foreman", "--settings", file("settings/foreman.json"),
    "--output-format", "json", "--json-schema", file("schema.json"), "--print-timeout", "3m", ...extra]);

export const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
