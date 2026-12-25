// Recorded `Live` messages, written from the contract types until WP-08's mock server is merged.
import type { Direction, FactoryView, JournalEvent, Live, WorkItem } from "@sf/contracts";

export const factory: FactoryView = { id: "sf", name: "software-factories", path: "/repo", applied: "3f9a1c2", foreman: false };

export function item(id: string, over: Partial<WorkItem> = {}): WorkItem {
  return {
    id, factory: "sf", definition: "3f9a1c2", title: `title of ${id}`, body: "", status: "running", stage: "implement",
    branch: `sf/${id}`, base: "0971b8f27ddd7d", tries: {}, runs: [], checks: [], controlSeq: 0,
    createdAt: "2026-12-25T10:00:00.000Z", updatedAt: "2026-12-25T10:00:00.000Z", ...over,
  };
}

export const hostile = '<img src=x onerror="alert(1)"><script>alert(2)</script>';

export const gated = item("sf-1", {
  status: "waiting",
  stage: "review",
  head: "a7574ce60c3885",
  attention: {
    kind: "gate", key: "review/1/merge", stage: "review", gate: "merge", prompt: "Merge this change?",
    answers: ["merge", "revise"], commit: "a7574ce60c3885", protectedPaths: [".factory/factory.yaml"],
  },
});

export const prompting = item("sf-2", {
  updatedAt: "2026-12-25T10:05:00.000Z",
  attention: { kind: "prompt", run: "sf-2/implement/1", key: "p1", promptKind: "permission", screen: `Allow Bash?\n${hostile}` },
});

export const blocked = item("sf-3", {
  status: "blocked",
  updatedAt: "2026-12-25T10:09:00.000Z",
  attention: { kind: "blocked", reason: "the attempt limit of stage implement is reached" },
});

export const running = item("sf-4", {
  updatedAt: "2026-12-25T10:20:00.000Z",
  checks: [{
    id: "sf-4/checks/1/test", check: "test", commit: "60c3885d03bed0", required: true, status: "failed",
    logPath: "/state/1-test.log", startedAt: "2026-12-25T10:10:00.000Z",
  }],
});

export const done = item("sf-5", { status: "done", updatedAt: "2026-12-25T10:30:00.000Z" });

export const direction: Direction = {
  todos: [{ text: "add the --json flag", status: "in_progress" }],
  lastMessage: hostile,
  recentTools: [{ name: "Bash", summary: hostile, at: "2026-12-25T10:11:00.000Z" }],
  denied: [{ tool: "Bash", input: "git push" }],
};

export const started: JournalEvent = {
  v: 1, at: "2026-12-25T10:00:00.000Z", key: "item:sf-4:created", type: "item.created", title: "title of sf-4",
};

export const recorded: Live[] = [
  { type: "hello", state: { factories: [factory], items: [done, running, blocked, prompting, gated] } },
  { type: "entry", factory: "sf", entry: { id: 1, at: "2026-12-25T10:00:00.000Z", from: "daemon", text: "sf-1 needs you" } },
  { type: "entry", factory: "sf", entry: { id: 1, at: "2026-12-25T10:01:00.000Z", from: "worker", text: hostile, item: "sf-4" } },
  { type: "event", item: "sf-4", event: started },
  { type: "direction", item: "sf-4", direction },
];
