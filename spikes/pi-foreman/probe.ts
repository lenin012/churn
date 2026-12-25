// Loaded only by the experiments, never by a foreman: shows what a run loaded, and injects crashes.
import { appendFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function probe(pi: ExtensionAPI) {
  const { PROBE_OUT: out, PROBE_KILL: kill, PROBE_STOP: stop } = process.env;
  const log = (value: unknown) => out && appendFileSync(out, `${JSON.stringify(value)}\n`);

  pi.on("session_start", (_event, ctx) => {
    log({
      activeTools: pi.getActiveTools(),
      allTools: pi.getAllTools().map((tool) => tool.name),
      commands: pi.getCommands().map((command) => `${command.source}:${command.name}`),
      systemPrompt: ctx.getSystemPrompt(),
    });
  });
  pi.on("before_agent_start", (event) => {
    const o = event.systemPromptOptions;
    log({ contextFiles: o.contextFiles?.map((f) => f.path), skills: o.skills?.map((s) => s.name) });
  });

  let requests = 0;
  pi.on("before_provider_request", (event) => {
    if (++requests === 1) {
      const request = (event.payload as { request?: Record<string, unknown> }).request ?? (event.payload as Record<string, unknown>);
      const config = (request.config ?? request) as Record<string, unknown>;
      log({ sentSystem: config.systemInstruction, sentTools: config.tools });
    }
    if (kill === "before-answer" && requests === 2) process.kill(process.pid, "SIGKILL");
  });
  pi.on("tool_result", (event) => {
    if (kill === "in-tool" && event.toolName === "start_attempt") process.kill(process.pid, "SIGKILL");
  });
  pi.on("tool_call", () => {
    if (stop) return { block: true, reason: "stopped by the probe", terminate: true };
  });
}
