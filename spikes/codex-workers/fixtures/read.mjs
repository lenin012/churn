// Prints what the kept live fixtures show. It starts no Codex process.
import * as fs from "node:fs";

const read = (name) => fs.readFileSync(new URL(name, import.meta.url), "utf8").trim().split("\n").map((line) => JSON.parse(line).record);
const events = read("live-stdout.jsonl");
const records = read("live-sessions.jsonl");
const of = (type) => records.filter((r) => r.payload?.type === type);

console.log(`first stdout line: ${events[0].type}; keys ${Object.keys(events[0]).join(",")}`);
const meta = records.find((r) => r.type === "session_meta").payload;
console.log(`thread_id is the session_meta id: ${events[0].thread_id === meta.id}; is the creator ID: ${events[0].thread_id === meta.creator_user_id}`);
console.log(`stdout items: ${[...new Set(events.flatMap((e) => (e.item ? [e.item.type] : [])))].join(",")}`);
console.log(`session record types: ${[...new Set(records.map((r) => (r.payload?.type ? `${r.type}/${r.payload.type}` : r.type)))].join(" ")}`);
for (const call of of("custom_tool_call")) console.log(`code-mode call ${call.payload.name}: ${call.payload.input.trim()}`);
for (const e of events) if (e.type === "item.completed" && e.item.type === "command_execution") console.log(`command exit ${e.item.exit_code}: ${e.item.command}`);
console.log(`final message: ${JSON.stringify(of("task_complete")[0].payload.last_agent_message)}`);
console.log(`turn.completed usage: ${JSON.stringify(events.at(-1).usage)}`);
for (const r of of("token_count")) console.log(`token_count total input ${r.payload.info.total_token_usage.input_tokens}, last input ${r.payload.info.last_token_usage.input_tokens}`);
const limits = of("token_count").at(-1).payload.rate_limits;
console.log(`rate_limits fields: ${Object.keys(limits).join(",")}`);
console.log(`primary ${JSON.stringify(limits.primary)}; secondary ${JSON.stringify(limits.secondary)}; reached ${limits.rate_limit_reached_type}`);
const context = records.find((r) => r.type === "turn_context").payload;
console.log(`turn_context: model ${context.model}, effort ${context.effort}, approval ${context.approval_policy}, sandbox ${context.sandbox_policy.type}`);
