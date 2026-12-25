import type { JournalEvent } from "@sf/contracts";

export function describe(event: JournalEvent): string {
  switch (event.type) {
    case "item.created":
      return `created: ${event.title}`;
    case "item.status":
      return [event.status, event.stage && `at ${event.stage}`, event.reason && `(${event.reason})`]
        .filter(Boolean)
        .join(" ");
    case "run.started":
      return `${event.run} launch ${event.launch} started: ${event.role} in ${event.terminal}`;
    case "run.ended":
      return `${event.run} ended: ${event.outcome ?? "no result"}${event.text ? `\n${event.text}` : ""}`;
    case "worker.status":
      return `${event.run} worker ${event.state}${event.kind ? ` (${event.kind})` : ""}`;
    case "check.started":
      return `check ${event.check.check} started`;
    case "check.ended":
      return `check ${event.check.check} ${event.check.status}`;
    case "commit":
      return `commit ${event.head.slice(0, 7)}: ${event.message}`;
    case "gate.opened":
      return `gate ${event.gate}: ${event.prompt}`;
    case "gate.answered":
      return `gate ${event.gate} answered ${event.answer}${event.note ? `: ${event.note}` : ""}`;
    case "message":
      return `${event.from} to worker, ${event.delivery === "unconfirmed" ? "delivery not confirmed" : event.delivery}: ${event.text}`;
    case "merged":
      return `merged into ${event.target} as ${event.commit.slice(0, 7)}`;
  }
}

export function clock(at: string): string {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
