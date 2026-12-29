// Carries out one script from the brief: the lines after `stub <role>/<n>:`, `stub <role>:`,
// or `stub:`, whichever is the most specific for the attempt.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout } from "node:timers/promises";
import { scriptedFindings } from "./stub-findings.ts";

const [briefPath, transcriptPath] =process.argv.slice(2);
const brief = readFileSync(briefPath!, "utf8");
const attemptId = /^# Attempt (\S+)/m.exec(brief)![1]!;
const [, role, n] = attemptId.split("/");
const scripts = new Map(
  [...brief.matchAll(/^stub(?: (\S+))?:\n([\s\S]*?)(?=^## |^stub[ :]|(?![\s\S]))/gm)].map((m) => [m[1] ?? "", m[2]!]),
);
const script = scripts.get(`${role}/${n}`) ?? scripts.get(role!) ?? scripts.get("") ?? "";

// What the session holds, once a `usage` line has said so.
let usage: Record<string, number> | undefined;
let lastAssistantId: string | undefined;

/** One transcript line, shaped as Claude Code writes it. */
const record = (type: "assistant" | "user", content: object[], more: object = {}, id: string = randomUUID()) => {
  if (type === "assistant") lastAssistantId = id;
  const message = { id, content, ...(usage && { model: "claude-haiku-stub", usage }) };
  const entry = { type, timestamp: new Date().toISOString(), message, ...more };
  appendFileSync(transcriptPath!, `${JSON.stringify(entry)}\n`);
};

// A `\n` in the script is a line break in the message.
const textBlock = (words: string) => [{ type: "text", text: words.replaceAll("\\n", "\n") }];

for (const line of script.split("\n").filter((l) => l.trim())) {
  const [, command, first, rest = ""] = /^\s*(\S+) (\S+)(?: (.*))?$/.exec(line) ?? [];
  const words = rest ? `${first} ${rest}` : first!;
  if (command === "write") {
    mkdirSync(dirname(first!), { recursive: true });
    writeFileSync(first!, `${rest}\n`);
  } else if (command === "sleep") {
    await setTimeout(Number(first) * 1000);
  } else if (command === "wait") {
    while (!existsSync(words)) await setTimeout(50);
  } else if (command === "usage") {
    const [input, cacheRead = 0, cacheCreation = 0, output = 0] = words.split(" ").map(Number);
    usage = {
      input_tokens: input!,
      cache_read_input_tokens: cacheRead,
      cache_creation_input_tokens: cacheCreation,
      output_tokens: output,
    };
  } else if (command === "cost") {
    // The session's running totals so far, by model: input, cache read, cache creation, output and, if given, the
    // 5-minute part of the creation. Any `say` comes first, or the totals are stale.
    const modelUsage = Object.fromEntries(Object.entries<number[]>(JSON.parse(words)).map(([model, counts]) => {
      const [inputTokens, cacheReadInputTokens, cacheCreationInputTokens, outputTokens, fiveMinutes] = counts;
      return [model, {
        inputTokens, cacheReadInputTokens, cacheCreationInputTokens, outputTokens,
        cacheCreationEphemeral5mInputTokens: fiveMinutes,
      }];
    }));
    appendFileSync(transcriptPath!, `${JSON.stringify({ type: "cost-state", modelUsage })}\n`);
  } else if (command === "say") {
    record("assistant", textBlock(words).map((block) => ({ ...block, text: scriptedFindings(briefPath!, block.text) })));
  } else if (command === "raw") {
    // As `say`, but with no findings added.
    record("assistant", textBlock(words));
  } else if (command === "more") {
    record("assistant", textBlock(words), {}, lastAssistantId);
  } else if (command === "deny") {
    const id = randomUUID();
    record("assistant", [{ type: "tool_use", id, name: "Bash", input: { command: words } }]);
    record("user", [{ type: "tool_result", tool_use_id: id, is_error: true }], { toolDenialKind: "permission-rule" });
  } else if (command === "status") {
    process.stdout.write(`\x1b]7501;state=${first}\x1b\\`);
  } else if (command === "churn") {
    // A refusal is an expected result, so only a failure to start counts.
    const { error } = spawnSync("churn",[first!, ...rest.split(" ").filter(Boolean)], { stdio: ["ignore", "inherit", "inherit"] });
    if (error) throw error;
  } else if (command === "exit") {
    process.exit(Number(first));
  } else {
    throw new Error(`unknown stub line: ${line}`);
  }
}
