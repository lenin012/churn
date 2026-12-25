// The server over scripted data, for the web app:
//   node --import tsx packages/daemon/src/server/mock.ts [port]
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Command, CommandResult, Direction, FactoryView, JournalEvent, Live, RoomEntry, WorkItem } from "@sf/contracts";
import { startServer, type ServerOptions } from "./index.ts";

const TOKEN = "mock-token";

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

async function mockData(): Promise<Pick<ServerOptions, "engine" | "journal" | "views">> {
  const logs = await mkdtemp(join(tmpdir(), "sf-mock-"));
  const listeners = new Set<(message: Live) => void>();
  const emit = (message: Live) => listeners.forEach((listener) => listener(message));
  const subscribe = (listener: (message: Live) => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };

  const factories: FactoryView[] = [
    { id: "softfac", name: "Software factories", path: "/code/software-factories", applied: "a1b2c3", foreman: true },
    { id: "policy", name: "Policy desk", path: "/code/policy-desk", foreman: false },
  ];

  function item(n: number, factory: string, title: string, rest: Partial<WorkItem>): WorkItem {
    return {
      id: `sf-${n}`,
      factory,
      definition: "a1b2c3",
      title,
      body: `${title}.\n\nDetails of the request.`,
      status: "running",
      stage: "implement",
      branch: `sf/sf-${n}`,
      base: "0971b8f",
      tries: { implement: 1 },
      runs: [],
      checks: [],
      controlSeq: 0,
      createdAt: ago(90),
      updatedAt: ago(5),
      ...rest,
    };
  }

  function run(n: number, ended: boolean): WorkItem["runs"][number] {
    return {
      id: `sf-${n}/implement/1`,
      stage: "implement",
      attempt: 1,
      role: "implementer",
      launch: 1,
      terminal: { name: `sf-${n}-implement-1`, address: `t${n}` },
      sessionId: "00000000-0000-4000-8000-000000000000",
      startedAt: ago(30),
      ...(ended && { endedAt: ago(10), result: { outcome: "done", text: "Added the **retry** button. <b>Not HTML.</b>" } }),
    };
  }

  async function check(n: number, name: string, status: "passed" | "failed" | "running", log: string): Promise<WorkItem["checks"][number]> {
    const logPath = join(logs, `sf-${n}-${name}.log`);
    await writeFile(logPath, log);
    return {
      id: `sf-${n}/checks/1/${name}`,
      check: name,
      commit: "03bed05",
      required: true,
      status,
      ...(status !== "running" && { exitCode: status === "passed" ? 0 : 1, endedAt: ago(8) }),
      logPath,
      startedAt: ago(9),
    };
  }

  const items: WorkItem[] = [
    item(1, "softfac", "Add a retry button", {
      status: "waiting",
      stage: "review",
      head: "03bed05",
      runs: [run(1, true)],
      checks: [await check(1, "test", "passed", "tests 12\npass 12\n"), await check(1, "typecheck", "passed", "ok\n")],
      attention: {
        kind: "gate",
        key: "review/1/approve",
        stage: "review",
        gate: "approve",
        prompt: "Merge this change?",
        answers: ["approve", "changes", "reject"],
        commit: "03bed05",
        protectedPaths: [".factory/factory.yaml"],
      },
    }),
    item(2, "softfac", "Show check logs in the timeline", {
      runs: [run(2, false)],
      attention: { kind: "prompt", run: "sf-2/implement/1", key: "sf-2/implement/1/prompt-1", promptKind: "permission", screen: "Bash command\n  npm install left-pad\n\n1. Yes\n2. No" },
    }),
    item(3, "softfac", "Write the crash tests", { runs: [run(3, false)] }),
    item(4, "policy", "Fix the date filter", {
      status: "blocked",
      runs: [run(4, true)],
      checks: [await check(4, "test", "failed", "tests 3\nfail 1\nAssertionError: expected 2 to equal 3\n")],
      attention: { kind: "blocked", reason: "The check 'test' failed 3 times." },
    }),
    item(5, "policy", "Upgrade the linter", { status: "paused", runs: [run(5, true)] }),
    item(6, "policy", "Remove the dead flag", { status: "queued", stage: undefined, tries: {} }),
    item(7, "softfac", "Add the workspace scaffold", { status: "done", stage: "merge", mergedAs: "60c3885", updatedAt: ago(60 * 24) }),
  ];

  let nextEntry = 1;
  const entries: (RoomEntry & { factory: string })[] = [];
  const events = new Map<string, JournalEvent[]>(items.map(({ id, title }) => [id, [{ v: 1, at: ago(90), key: `${id}:created`, type: "item.created", title }]]));

  function say(factory: string, from: RoomEntry["from"], text: string, id?: string) {
    const entry: RoomEntry = { id: nextEntry++, at: new Date().toISOString(), from, text, ...(id && { item: id }) };
    entries.push({ ...entry, factory });
    emit({ type: "entry", factory, entry });
  }

  say("softfac", "owner", "/work Add a retry button");
  say("softfac", "daemon", "Created sf-1.", "sf-1");
  say("softfac", "worker", "Added the retry button. The checks pass.", "sf-1");
  say("softfac", "daemon", "sf-1 is waiting at the gate 'approve'.", "sf-1");
  say("softfac", "foreman", "Two items need you: sf-1 and sf-2.");
  say("policy", "daemon", "sf-4 is blocked: the check 'test' failed 3 times.", "sf-4");

  function record(id: string, event: JournalEvent) {
    events.get(id)!.push(event);
    emit({ type: "event", item: id, event });
  }

  function update(changed: WorkItem, status: WorkItem["status"], text: string) {
    changed.status = status;
    delete changed.attention;
    changed.updatedAt = new Date().toISOString();
    emit({ type: "item", item: changed });
    record(changed.id, { v: 1, at: changed.updatedAt, key: `${changed.id}:${status}:${nextEntry}`, type: "item.status", status, stage: changed.stage });
    say(changed.factory, "daemon", text, changed.id);
  }

  function apply(command: Command): CommandResult {
    if (command.type === "definition.apply") {
      const factory = factories.find(({ id }) => id === command.factory);
      if (!factory) return { ok: false, error: "not_found", message: "No such factory." };
      factory.applied = command.hash;
      emit({ type: "factory", factory });
      return { ok: true };
    }
    if (command.type === "work.create") {
      const created = item(items.length + 1, command.factory, command.title, { body: command.body, status: "queued", stage: undefined, createdAt: ago(0) });
      items.push(created);
      events.set(created.id, []);
      update(created, "queued", `Created ${created.id}.`);
      return { ok: true, item: created.id };
    }
    if (command.type === "room.say") {
      say(command.factory, "owner", command.text, command.item);
      const title = command.item ? undefined : /^\/work\s+(.+)/.exec(command.text)?.[1];
      if (title) return apply({ type: "work.create", factory: command.factory, title, body: "" });
      if (!command.item) say(command.factory, "foreman", `The mock only repeats: ${command.text}`);
      return { ok: true };
    }
    const target = items.find(({ id }) => id === command.item);
    if (!target) return { ok: false, error: "not_found", message: `No item ${command.item}.` };
    if (command.type === "gate.answer") {
      if (target.attention?.kind !== "gate" || target.attention.key !== command.key) return { ok: false, error: "stale", message: "That gate is not open." };
      update(target, command.answer === "approve" ? "done" : "running", `${target.id}: ${command.answer}.`);
    } else if (command.type === "prompt.answer") {
      const asked = target.attention;
      if (asked?.kind !== "prompt" || asked.run !== command.run || asked.key !== command.key) {
        return { ok: false, error: "stale", message: "The worker is not asking that." };
      }
      update(target, "running", `Typed ${command.keys.join(" ")}.`);
    } else if (command.control.type === "steer") {
      say(target.factory, "owner", command.control.text, target.id);
    } else {
      const status = ({ pause: "paused", resume: "running", retry: "running", cancel: "cancelled" } as const)[command.control.type];
      update(target, status, `${target.id} is ${status}.`);
    }
    return { ok: true, item: target.id };
  }

  const results = new Map<string, CommandResult>();
  const direction: Direction = {
    todos: [
      { text: "Read the timeline component", status: "completed" },
      { text: "Add the log view", status: "in_progress" },
      { text: "Test it", status: "pending" },
    ],
    lastMessage: "Adding the log view now.",
    recentTools: [{ name: "Read", summary: "src/timeline.tsx", at: ago(2) }],
    denied: [{ tool: "Bash", input: "git push" }],
  };

  // A steady change, so a connected page has something live to show.
  setInterval(() => {
    direction.recentTools = [...direction.recentTools, { name: "Bash", summary: "npm test", at: new Date().toISOString() }].slice(-10);
    emit({ type: "direction", item: "sf-3", direction });
  }, 5000).unref();

  return {
    engine: {
      async execute(id, command) {
        const result = results.get(id) ?? apply(command);
        results.set(id, result);
        return result;
      },
      items: async () => items,
      item: async (id) => items.find((candidate) => candidate.id === id),
      entries: async (where, limit) =>
        entries
          .filter((entry) => ("item" in where ? entry.item === where.item : entry.factory === where.factory))
          .slice(-limit)
          .map(({ factory: _, ...entry }) => entry),
      subscribe,
    },
    journal: {
      // The real journal counts bytes; the mock counts events.
      read: async (id, after = 0) => ({ events: events.get(id)!.slice(after), next: events.get(id)!.length }),
    },
    views: {
      factories: async () => factories,
      direction: async (of) => (of.runs.length > 0 ? direction : undefined),
      diff: async (of) =>
        `diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-const title = "old";\n+const title = ${JSON.stringify(of.title)};\n`,
      // The engine's subscription already carries every mock message.
      subscribe: () => () => {},
    },
  };
}

const server = await startServer({
  ...(await mockData()),
  webDir: fileURLToPath(new URL("../../../web/dist", import.meta.url)),
  token: TOKEN,
  port: Number(process.argv[2] ?? 7411),
});

const base = `http://127.0.0.1:${server.port}`;
console.log(`Mock daemon on ${base}`);
console.log(`Open once: ${base}/login?code=${server.createLoginCode()}`);
console.log(`Or send:   Authorization: Bearer ${TOKEN}`);
