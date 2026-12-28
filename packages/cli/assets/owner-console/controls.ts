// The floor's summary and the `/churn` menu of the owner console (ADR 0075). Only the owner's choices here write, and
// only to the curator: what else the floor asks of the owner is shown as a command and never run.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Context } from "./attach.ts";
import type { Binding } from "./binding.ts";
import { historyLines } from "./briefing.ts";
import { consoleClient, type Exec, type Floor, type Outcome } from "./client.ts";
import type { directEdit, Preview, Proposal } from "./direct-edit.ts";
import { curating, monitor, needsOwner, shownState } from "./monitor.ts";
import type { Operation } from "./operations.ts";

/** pi-tui's helpers, which `extension.ts` passes in. */
export interface Widths {
  truncateToWidth(text: string, width: number): string;
  wrapTextWithAnsi(text: string, width: number): string[];
}

type Request = Floor["requests"][number];
type Item = [label: string, open: (ctx: Context) => Promise<void>];

const PAGE = 18;
const READ_ONLY = "read only: no side is declared, so this console writes nothing";
const TYPE = "Type it";
const FILE = "From a file";
const ASSISTANT = "From the assistant's last message";
const RETRY = "Retry with the same key";
const DROP = "Drop the record";
const REVIEW = "Review direct edit";
const READ_AGAIN = "Return to read-only";
const CANCEL = "Cancel: change nothing";
const APPLY = "Apply this patch";
const FACTORY = "Use the factory instead";

/** Records are data: nothing in them may reach the terminal as a control sequence. */
const plain = (text: string) => text.replaceAll("\t", "  ").replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "");

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");

const indented = (text: string, indent = "  ") => text.split("\n").map((line) => indent + line);

/** Every field of a draft, however it is shaped, so that nothing of it is left out. */
function linesOf(value: unknown, indent = ""): string[] {
  if (Array.isArray(value)) {
    if (!value.length) return [`${indent}(none)`];
    return value.flatMap((item) => {
      const [first = "", ...rest] = linesOf(item, `${indent}  `);
      return [`${indent}- ${first.trimStart()}`, ...rest];
    });
  }
  if (typeof value !== "object" || value === null) return indented(String(value), indent);
  return Object.entries(value).flatMap(([key, inner]) => {
    if (typeof inner === "object" && inner !== null) return [`${indent}${key}:`, ...linesOf(inner, `${indent}  `)];
    const [first = "", ...rest] = String(inner).split("\n");
    return [`${indent}${key}: ${first}`, ...rest.map((line) => `${indent}  ${line}`)];
  });
}

function requestLines(row: Request): string[] {
  const draft = row.draft;
  return [
    `Request ${row.request}`,
    `State: ${shownState(row)} · origin: ${row.origin}`,
    `Revision: ${row.revision ?? "none"}`,
    ...(row.runnerGone
      ? [
        "",
        "The curator's run ended without a result. Run this yourself; the console does not:",
        "  churn curate list --json",
        "It marks the request failed. Then open it here again to retry.",
      ]
      : []),
    ...(row.reason === null ? [] : ["", "Reason:", ...indented(row.reason)]),
    "",
    "Text:",
    ...indented(row.text),
    ...(row.questions ?? []).flatMap((question, i) => [
      "",
      `Question ${i + 1} (${question.field}${question.blocks ? ", blocks" : ""}): ${question.question}`,
      `  options: ${question.options.join(" | ") || "(none)"}`,
      `  default: ${question.default}`,
    ]),
    ...(draft ? ["", `Draft ${draft.kind}:`, ...linesOf(draft[draft.kind], "  ")] : []),
  ];
}

/** A scrollable view; true means go on to what can be done with it. */
async function show(ctx: Context, widths: Widths, lines: string[]): Promise<boolean> {
  const chosen = await ctx.ui.custom<boolean>((tui, _theme, keys, done) => {
    let top = 0;
    let last = 0;
    const move = (by: number) => {
      top = Math.max(0, Math.min(last, top + by));
      tui.requestRender();
    };
    return {
      render(width: number): string[] {
        const all = lines.flatMap((line) => plain(line).split("\n")).flatMap((line) => widths.wrapTextWithAnsi(line, width));
        last = Math.max(0, all.length - PAGE);
        top = Math.min(top, last);
        const at = `${top + 1}-${Math.min(all.length, top + PAGE)} of ${all.length} · ↑↓ scroll · enter next · esc back`;
        return [...all.slice(top, top + PAGE), at].map((line) => widths.truncateToWidth(line, width));
      },
      handleInput(data: string): void {
        if (keys.matches(data, "tui.select.up")) move(-1);
        else if (keys.matches(data, "tui.select.down")) move(1);
        else if (keys.matches(data, "tui.select.pageUp")) move(-PAGE);
        else if (keys.matches(data, "tui.select.pageDown")) move(PAGE);
        else if (keys.matches(data, "tui.select.confirm")) done(true);
        else if (keys.matches(data, "tui.select.cancel")) done(false);
      },
      invalidate() {},
    };
  });
  return chosen === true;
}

/** The text of the newest assistant message on the session's branch that has any. */
function lastAnswer(ctx: Context): string | undefined {
  for (const entry of ctx.sessionManager.getBranch().toReversed()) {
    if (entry.type !== "message" || entry.message?.role !== "assistant" || !Array.isArray(entry.message.content)) continue;
    const text = entry.message.content
      .flatMap((part: { type: string; text?: string }) => (part.type === "text" ? [part.text] : []))
      .join("\n");
    if (text.trim()) return text;
  }
  return undefined;
}

export function controls(
  pi: Exec,
  binding: Binding,
  widths: Widths,
  head: (ctx: Context) => string[],
  direct: ReturnType<typeof directEdit>,
) {
  const client = consoleClient(pi, binding);
  /** The texts sent from this console, so that a retry need not ask for them again. */
  const texts = new Map<string, string>();
  let watching: ReturnType<typeof monitor> | undefined;
  let last: Promise<unknown> = Promise.resolve();

  /** One read at a time, each started at or after its call, so that it shows what was true then. */
  const read = (after?: number, signal?: AbortSignal): Promise<Floor> => {
    const next = last.catch(() => {}).then(() => {
      signal?.throwIfAborted();
      return client.readFloor(after, signal);
    });
    last = next;
    return next;
  };

  const counts = (floor: Floor): string[] => {
    const waiting = floor.orders.filter(needsOwner).length;
    const running = floor.orders.filter((order) => order.status === "running").length;
    const asked = floor.requests.filter((request) => request.state === "asked").length;
    const unknown = client.pending().length;
    return [
      `waiting ${waiting} · running ${running} · asked ${asked}`,
      ...(unknown ? [`writes with an unknown outcome: ${unknown}`] : []),
    ];
  };

  /** A failed read says so and never looks like an empty floor. */
  const unreadable = (error: Error) => [`the floor could not be read: ${plain(error.message)}`];

  const note = (ctx: Context, message: string, type: "info" | "warning" = "info") =>
    ctx.ui.notify(`churn: ${plain(message)}`, type);

  const report = (ctx: Context, outcome: Outcome | undefined) => {
    if (!outcome) return note(ctx, "another write is in flight: nothing was sent", "warning");
    if (outcome.kind === "applied") {
      const orders = outcome.result.orders?.map(({ order }) => order).join(", ");
      return note(ctx, `done: request ${outcome.result.request}${orders ? `, orders ${orders}` : ""}`);
    }
    if (outcome.kind === "refused") return note(ctx, `refused: ${outcome.reason}`, "warning");
    note(ctx, `outcome unknown: ${outcome.reason}\nIt may or may not have applied. Check the floor, then retry or drop it ` +
      "under `unknown write` in /churn.", "warning");
  };

  const confirmed = (ctx: Context, action: string, origin: string, request: string, revision: string) =>
    ctx.ui.confirm(
      `${action}?`,
      `Project: ${binding.repo}\nOrigin: ${origin}\nRequest: ${request}\nRevision: ${revision}`,
    );

  /** Text for a request, from where the owner picks it. */
  async function textFrom(ctx: Context, asksWhoWrote: boolean): Promise<{ text: string; external: boolean } | undefined> {
    const source = await ctx.ui.select("Where is the text?", [TYPE, FILE, ASSISTANT, "Back"]);
    let text: string | undefined;
    let external = false;
    if (source === TYPE) {
      text = await ctx.ui.editor("New request: your words", "");
    } else if (source === FILE) {
      const name = await ctx.ui.input("File with the request", "a path, from the project folder");
      if (!name?.trim()) return undefined;
      const path = resolve(binding.repo, name.trim());
      try {
        // Not a pipe or a device, which a read would wait on.
        if (!statSync(path).isFile()) throw new Error(`${path} is not a file`);
        text = readFileSync(path, "utf8");
      } catch (error) {
        note(ctx, (error as Error).message, "warning");
        return undefined;
      }
      if (asksWhoWrote) external = !(await ctx.ui.confirm("Did you write this file yourself?", path));
    } else if (source === ASSISTANT) {
      const answer = lastAnswer(ctx);
      if (answer === undefined) {
        note(ctx, "this session has no message of the assistant yet", "warning");
        return undefined;
      }
      // External also after edits: most of it is not the owner's words.
      text = await ctx.ui.editor("From the assistant: sent as external text", answer);
      external = true;
    }
    return text?.trim() ? { text, external } : undefined;
  }

  /** Submits ready text as a new request, once the owner confirms it with its origin. */
  async function submitNew(ctx: Context, text: string, external: boolean) {
    const hash = hashOf(text);
    if (client.pending().some((operation) => operation.command === "curate new" && operation.textHash === hash)) {
      note(ctx, "a submission of this text has an unknown outcome: this would be a second one. To retry it, open it " +
        "under `unknown write`.", "warning");
    }
    if (!(await confirmed(ctx, "Submit a new request", external ? "external" : "owner", "new", "none"))) return false;
    texts.set(hash, text);
    report(ctx, await client.submit(text, { external }));
    return true;
  }

  async function newRequest(ctx: Context) {
    const written = await textFrom(ctx, true);
    if (written) await submitNew(ctx, written.text, written.external);
  }

  /** Drops this proposal, and not one that has replaced it. */
  const drop = (proposal: Proposal) => {
    if (direct.proposal() === proposal) direct.clear();
  };

  async function useFactory(ctx: Context, proposal: Proposal, patch?: string) {
    const text = await ctx.ui.editor(
      "From the assistant: sent as external text",
      `${proposal.summary}\n\n${patch ?? JSON.stringify(proposal.edits, null, 2)}`,
    );
    // Once it is a request, it is not also applied from here.
    if (text?.trim() && await submitNew(ctx, text, true)) drop(proposal);
  }

  async function notApplied(ctx: Context, proposal: Proposal, why: string, differing: string[], patch?: string) {
    drop(proposal);
    const files = differing.length
      ? `These files hold the new text, uncommitted: ${differing.join(", ")}`
      : "No file holds the new text.";
    note(ctx, `the direct edit was not applied: ${why}\n${files}\nAsk the assistant for a revised proposal.`, "warning");
    const action = await ctx.ui.select("The direct edit was not applied", [FACTORY, "Back"]);
    if (action === FACTORY) await useFactory(ctx, proposal, patch);
  }

  async function reviewEdit(ctx: Context) {
    const proposal = direct.proposal();
    if (!proposal) return note(ctx, "no direct edit is proposed: ask the assistant for one small change");
    let shown: Preview;
    try {
      shown = await direct.preview();
    } catch (error) {
      return notApplied(ctx, proposal, (error as Error).message, []);
    }
    const lines = [
      "Direct edit, not applied",
      "",
      "Summary, in the assistant's words:",
      ...indented(shown.proposal.summary),
      "",
      "Files:",
      ...shown.changes.map(({ path }) => `  ${path}`),
      "",
      ...shown.patch.split("\n"),
    ];
    if (!(await show(ctx, widths, lines))) return;
    // Cancel is first, so that a second Enter cannot apply.
    const action = await ctx.ui.select("Apply this patch to the main checkout?", [CANCEL, APPLY, FACTORY]);
    if (action === FACTORY) return useFactory(ctx, shown.proposal, shown.patch);
    if (action === CANCEL) return drop(shown.proposal);
    // Escape keeps the proposal.
    if (action !== APPLY) return;
    let result: Awaited<ReturnType<typeof direct.apply>>;
    try {
      result = await direct.apply(shown, ctx, () => widget(ctx, []));
    } catch (error) {
      return notApplied(ctx, shown.proposal, (error as Error).message, [], shown.patch);
    }
    if (result.error) return notApplied(ctx, shown.proposal, result.error.message, result.written, shown.patch);
    note(ctx, `applied: ${result.written.join(", ")} changed, uncommitted in the checkout ${binding.repo}`);
  }

  async function openRequest(ctx: Context, id: string) {
    // What the owner wrote, offered again when the request changed before it was sent.
    let typed = "";
    for (;;) {
      const row = (await read()).requests.find((request) => request.request === id);
      if (!row) return note(ctx, `request ${id} no longer waits for you`);
      if (!(await show(ctx, widths, requestLines(row)))) return;
      if (!binding.side) return note(ctx, READ_ONLY);
      const { revision, origin } = row;
      if (!revision) return;
      const actions = row.state === "asked" ? ["Answer"]
        : row.state === "drafted" ? ["Hand in", "Revise"]
        : ["Retry with an answer"];
      const action = await ctx.ui.select(`Request ${id}`, [...actions, "Back"]);
      if (!action || action === "Back") return;
      let text = "";
      if (action !== "Hand in") {
        const answer = await ctx.ui.editor(`${action}: your exact words`, typed);
        if (!answer?.trim()) return;
        text = typed = answer;
      }
      if (!(await confirmed(ctx, action, origin, id, revision))) return;
      // The CLI compares the revision too; this shows the new version instead of a refusal.
      if ((await read()).requests.find((request) => request.request === id)?.revision !== revision) {
        note(ctx, `request ${id} changed since you opened it: nothing was sent`, "warning");
        continue;
      }
      if (action === "Hand in") return report(ctx, await client.handIn(id, revision));
      texts.set(hashOf(text), text);
      return report(ctx, await client.answer(id, revision, text));
    }
  }

  async function openUnknown(ctx: Context, operation: Operation) {
    const { command, request, revision, origin, textHash, at, key } = operation;
    const title = `${command}, sent ${at}: outcome unknown\nRequest: ${request ?? "new"}\nOrigin: ${origin}`;
    const action = await ctx.ui.select(title, [RETRY, DROP, "Back"]);
    if (action === DROP) {
      const sure = await ctx.ui.confirm(`${DROP}?`,
        "Its key is lost. The write may have applied: look at the floor before you send it again.");
      if (sure) client.forget(key);
      return;
    }
    if (action !== RETRY) return;
    let text = textHash === null ? "" : texts.get(textHash);
    if (text === undefined) {
      text = command === "curate new"
        ? (await textFrom(ctx, false))?.text
        : await ctx.ui.editor("The same answer, exactly", "");
      if (text === undefined) return;
      // Another text would get another key, and could do the work twice.
      if (hashOf(text) !== textHash) return note(ctx, "not the same text: nothing was sent, the record stays", "warning");
    }
    if (!(await confirmed(ctx, RETRY, origin, request ?? "new", revision ?? "none"))) return;
    if (command === "curate new") {
      return report(ctx, await client.submit(text, { external: origin === "external", retry: key }));
    }
    if (command === "curate answer") return report(ctx, await client.answer(request!, revision!, text));
    report(ctx, await client.handIn(request!, revision!));
  }

  function inbox(floor: Floor | undefined): Item[] {
    const first = (text: string) => plain(text.trim().split("\n")[0]!);
    const view = (lines: string[]) => async (ctx: Context) => void (await show(ctx, widths, lines));
    const requests = (floor?.requests ?? [])
      .filter((row) => !curating(row))
      .map((row): Item => (
        [`${shownState(row)}: ${first(row.text).slice(0, 60)} [${row.request.slice(0, 8)}]`, (ctx) => openRequest(ctx, row.request)]
      ));
    const orders = (floor?.orders ?? [])
      .filter(needsOwner)
      .map((order): Item => {
        const action = order.ownerAction as { kind: string } | undefined;
        const command = order.status === "held" || action?.kind === "release" ? `churn release ${order.order}`
          : action?.kind === "merge" ? `churn merge ${order.order}`
          : action?.kind === "reply" ? `churn say ${order.order} --text-file <file>`
          // The recorded next step of a fix holds its command.
          : undefined;
        const fields = ["status", "cause", "reason", "release", "until", "next"]
          .filter((name) => order[name] !== null && order[name] !== undefined)
          .flatMap((name) => indented(`${name}: ${order[name]}`, ""));
        const lines = [
          `${order.title} (${order.order})`,
          ...fields,
          ...(command ? ["", "Run it yourself; the console does not:", `  ${command}`] : []),
        ];
        return [`${order.status === "held" ? "held" : "needs you"}: ${first(order.title)} [${order.order}]`, view(lines)];
      });
    const homes = (floor?.homePatches ?? []).map(({ order, title, command }): Item => (
      [`home approval: ${first(title)} [${order}]`,
        view([`${title} (${order})`, "needs home approval", "", "Run it yourself; the console does not:", `  ${command}`])]
    ));
    const unknown = binding.side
      ? client.pending().map((operation): Item => (
        [`unknown write: ${operation.command} [${operation.key.slice(0, 8)}]`, (ctx) => openUnknown(ctx, operation)]
      ))
      : [];
    return [...unknown, ...requests, ...orders, ...homes];
  }

  /** In the terminal the lines are wrapped at each render, so that they also fit after a resize. */
  const widget = (ctx: Context, lines: string[]) => {
    const all = [...head(ctx), ...lines];
    if (ctx.mode !== "tui") return ctx.ui.setWidget("churn", all);
    ctx.ui.setWidget("churn", () => ({
      render: (width) =>
        all.flatMap((line) => widths.wrapTextWithAnsi(plain(line), width))
          .map((line) => widths.truncateToWidth(line, width)),
      invalidate() {},
    }));
  };

  function stop() {
    watching?.stop();
    watching = undefined;
  }

  return {
    stop,
    read,

    /** Watches the floor for this terminal until `stop`. */
    async start(ctx: Context): Promise<void> {
      stop();
      // Two terminals may open one session, so the process is named too. A reload keeps both.
      const terminal = `${ctx.sessionManager.getSessionId().replace(/[^\w-]/g, "_")}-${process.pid}`;
      watching = monitor({
        file: join(dirname(binding.sessions), "monitor", `${terminal}.json`),
        read,
        notify: (message, type) => note(ctx, message, type),
        draw: (floor, lines) =>
          widget(ctx, floor instanceof Error ? unreadable(floor) : [...counts(floor), ...lines]),
      });
      await watching.start();
    },

    async menu(ctx: Context): Promise<void> {
      for (;;) {
        let floor: Floor | undefined;
        let lines: string[];
        try {
          floor = await read();
          lines = counts(floor);
        } catch (error) {
          lines = unreadable(error as Error);
        }
        if (floor && watching) watching.show(floor);
        else widget(ctx, lines);
        const items = inbox(floor);
        const notices = floor ? (watching?.unacknowledged(floor) ?? 0) : 0;
        if (notices) items.push([`Acknowledge notices (${notices})`, async () => watching?.acknowledge(floor!)]);
        if (floor) items.push(["History", async () => void (await show(ctx, widths, historyLines(floor!)))]);
        const title = [...head(ctx), ...lines, ...(binding.side ? [] : [READ_ONLY])].join("\n");
        const own: Item[] = binding.side
          ? [
            ["New request", newRequest],
            [REVIEW, reviewEdit],
            ...(direct.status() === "proposed" ? [[READ_AGAIN, async () => direct.clear()] satisfies Item] : []),
          ]
          : [];
        const all = [...own, ...items];
        const choice = await ctx.ui.select(title, [...all.map(([label]) => label), "Refresh", "Close"]);
        if (choice === undefined || choice === "Close") return;
        const open = all.find(([label]) => label === choice)?.[1];
        try {
          await open?.(ctx);
        } catch (error) {
          note(ctx, (error as Error).message, "warning");
        }
      }
    },
  };
}
