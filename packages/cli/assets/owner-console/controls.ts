// The floor's summary and the `/churn` menu of the owner console (ADR 0075). Only the owner's choices here write, and
// only to the curator: what else the floor asks of the owner is shown as a command and never run.
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Context, Pi } from "./attach.ts";
import { type Binding, DELEGATED_TOOLS, fingerprint, TOOLS } from "./binding.ts";
import { historyLines } from "./briefing.ts";
import {
  consoleClient, type DelegatedOp, type Floor, type GrantOp, type GrantReport, type Limits, type Outcome,
} from "./client.ts";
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
const AUTOPILOT = "Autopilot";
const NEW_GRANT = "New grant";
const ISSUE = "Issue this grant";
const DONE = "Done";
const MODES = ["Read-only", "Assisted", "Autopilot"];

/** How the owner lets the assistant write. It is kept in memory only, and only for the session it was chosen in. */
type Mode =
  | { kind: "read-only" }
  | { kind: "assisted"; session: string }
  | { kind: "autopilot"; session: string; grantId: string };

const OPERATIONS = {
  submit: ["text"],
  answer: ["request", "revision", "choices", "justification"],
  revise: ["request", "revision", "text"],
  hand_in: ["request", "revision"],
};

const DELEGATE_PARAMETERS = {
  type: "object",
  properties: {
    operation: { type: "string", enum: Object.keys(OPERATIONS) },
    request: { type: "string", description: "The request id. Not for `submit`." },
    revision: { type: "string", description: "The request's revision as the records give it. Not for `submit`." },
    text: { type: "string", description: "For `submit`, and for `revise` except under Autopilot." },
    choices: { type: "array", items: { type: "integer" }, description: "`answer`: an option's index for each question." },
    justification: { type: "string", description: "`answer`: why, in at most 300 characters." },
  },
  required: ["operation"],
  additionalProperties: false,
};

/** Control and invisible characters are shown, so that what is confirmed is what is read. */
const visible = (text: string) =>
  text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g,
    (char) => `<U+${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}>`);

/** What a grant may allow, each only when the owner picks it. */
const PERMISSIONS = ["submit", "answer", "revise", "hand_in", "retry"];
/** A `breaking` or `behavior` choice is always the owner's. */
const CHOICE_KINDS = ["public_name", "placement", "internal"];

const dollars = (micros: number) => `$${(micros / 1_000_000).toFixed(2)}`;

const ceilingLine = (ceiling: number | null) =>
  ceiling === null
    ? "No monetary ceiling"
    : `Monetary ceiling ${dollars(ceiling)}: a route without an enforceable price will pause this grant`;

const lines = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean);

function termLines(grant: Pick<GrantReport, "outcome" | "criteria" | "scope" | "actions" | "choices" | "limits">) {
  return [
    `Outcome: ${grant.outcome ?? "(bounds other grants)"}`,
    "Criteria:",
    ...grant.criteria.map(({ id, text, check, evidence }) =>
      `  ${id}: ${text} (${evidence === "visual" ? "needs eyes" : `proved by ${check}`})`),
    `Paths: ${grant.scope.paths.join(", ") || "(none)"}`,
    `Leave alone: ${grant.scope.leave.join(", ") || "(none)"}`,
    `Permissions: ${grant.actions.join(", ") || "(none)"}`,
    `Choices it may make: ${grant.choices.join(", ") || "(none)"}`,
    `Limits: ${grant.limits.retries} retries, ${grant.limits.concurrent} at once`,
  ];
}

function grantLines(grant: GrantReport): string[] {
  const short = (subject: string) => subject.slice(0, 8);
  const listed = (title: string, items: string[]) => [`${title}:`, ...(items.length ? items.map((i) => `  ${i}`) : ["  (none)"])];
  return [
    `Grant ${grant.grantId}`,
    `${grant.state} · version ${grant.version} · ${grant.level}`,
    ...termLines(grant),
    ceilingLine(grant.ceiling?.ceiling ?? grant.limits.ceilingMicros),
    ...(grant.ceiling
      ? [`Spent ${dollars(grant.ceiling.spent)}, held ${dollars(grant.ceiling.held)}`]
      : []),
    `Expires: ${grant.expiresAt}`,
    ...(grant.result ? [`Result: ${grant.result}`] : []),
    ...listed("Active", grant.inFlight.map(({ subject, kind, state }) => `${kind} ${subject}: ${state ?? "not seen yet"}`)),
    ...listed("Milestones", grant.milestones.map(({ subject, name, at }) => `${at} ${name} [${short(subject)}]`)),
    ...listed("Decisions", grant.operations.map(({ actor, action, target, outcome, justification, answers }) =>
      `${actor} ${action} [${short(target)}]: ${outcome}` +
      (Array.isArray(answers) ? ` · chose ${answers.map((a: any) => a.chosen).join(", ")}` : "") +
      (typeof justification === "string" ? ` · ${justification}` : ""))),
    ...listed("Retries", grant.retries.map(({ subject, used, left }) => `[${short(subject)}] ${used} used, ${left} left`)),
    ...listed("Open packets", grant.packets.map(({ id, subject }) => `${short(id)} about [${short(subject)}]`)),
  ];
}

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
      ...(question.default === undefined ? [] : [`  default: ${question.default}`]),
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
  pi: Pi,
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

  let mode: Mode = { kind: "read-only" };
  let registered = false;

  const readOnly = () => {
    mode = { kind: "read-only" };
    if (registered) pi.setActiveTools!(TOOLS);
  };

  /** The mode as it holds now: another session, or anything changed since the launch, means Read-only. */
  function current(ctx: Context): Mode {
    if (mode.kind !== "read-only" &&
      (ctx.sessionManager.getSessionId() !== mode.session || fingerprint(binding) !== binding.fingerprint)) {
      readOnly();
    }
    return mode;
  }

  const modeName = (ctx: Context) => {
    const now = current(ctx);
    return now.kind === "read-only" ? "Read-only"
      : now.kind === "assisted" ? "Assisted"
      : `Autopilot under grant ${now.grantId.slice(0, 8)}`;
  };

  /** One call of the assistant's `delegate`. Its refusals are thrown, so that it reads them as errors. */
  async function delegate(params: Record<string, unknown>, ctx: Context): Promise<string> {
    const started = current(ctx);
    if (started.kind === "read-only") throw new Error("the console is read-only: only the owner changes that, under /churn");
    const still = () => {
      if (current(ctx) !== started) throw new Error("the mode or the session changed: nothing was sent");
    };

    const { operation, ...given } = params as { operation: keyof typeof OPERATIONS; [field: string]: unknown };
    if (!Object.hasOwn(OPERATIONS, operation)) throw new Error(`operation is one of ${Object.keys(OPERATIONS).join(", ")}`);
    const autopilot = started.kind === "autopilot";
    const fields = OPERATIONS[operation].filter((name) => !(autopilot && operation === "revise" && name === "text"));
    if (Object.keys(given).some((name) => !fields.includes(name)) || fields.some((name) => given[name] === undefined)) {
      throw new Error(`${operation} takes ${fields.join(", ")}, and nothing else`);
    }
    const { request, revision, text, choices, justification } = given as {
      request?: string; revision?: string; text?: string; choices?: number[]; justification?: string;
    };
    const requestId = operation === "submit" ? randomUUID() : request!;
    const base = {
      session: ctx.sessionManager.getSessionId(),
      model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null,
      requestId,
    };
    const op = (
      operation === "submit" ? { ...base, op: operation, text: text! }
      : operation === "answer"
        ? { ...base, op: operation, revision: revision!, choices: choices!, justification: justification! }
      : operation === "revise" ? { ...base, op: operation, revision: revision!, ...(text !== undefined && { text }) }
      : { ...base, op: operation, revision: revision! }
    ) satisfies DelegatedOp;

    let authority: { grantId: string } | { confirmationId: string };
    if (started.kind === "autopilot") {
      authority = { grantId: started.grantId };
    } else {
      const row = operation === "submit" ? undefined : (await read()).requests.find((found) => found.request === requestId);
      if (operation !== "submit" && (!row || row.revision !== revision)) {
        throw new Error(`request ${requestId} is not at that revision: read it again`);
      }
      let shown: string[];
      let input: unknown;
      if (op.op === "answer") {
        const questions = row!.questions ?? [];
        if (!Array.isArray(choices) || choices.length !== questions.length ||
          questions.some(({ options }, i) => options[choices[i]!] === undefined)) {
          throw new Error("it takes the index of one listed option for each question");
        }
        shown = [
          ...questions.flatMap(({ question, options }, i) => [`Question: ${question}`, `Chosen: ${options[choices[i]!]}`]),
          `Justification: ${justification}`,
        ];
        input = { choices, justification };
      } else if (op.op === "hand_in") {
        const draft = row!.draft;
        if (!draft) throw new Error(`request ${requestId} has no draft to hand in`);
        shown = [`Draft ${draft.kind}:`, ...linesOf(draft[draft.kind], "  ")];
        input = null;
      } else {
        shown = [text!];
        input = { text };
      }
      const yes = await ctx.ui.confirm(`Let the assistant ${operation.replace("_", " ")}?`, visible([
        `Project: ${binding.repo}`,
        `Action: ${operation}`,
        `Target: ${operation === "submit" ? "a new request" : `request ${requestId}`}`,
        `Revision: ${revision ?? "none"}`,
        `Origin: ${row?.origin ?? "external"}`,
        "",
        ...shown,
      ].join("\n")));
      if (!yes) return "The owner said no. Nothing was changed.";
      still();
      const confirmed = await client.grant(
        { op: "confirm", action: operation, target: requestId, revision: revision ?? null, input });
      if (confirmed?.kind !== "applied") {
        throw new Error(`not confirmed: ${confirmed?.reason ?? "another write is in flight"}`);
      }
      authority = { confirmationId: confirmed.result.confirmationId! };
    }
    still();

    const outcome = await client.delegate({ ...op, ...authority });
    if (!outcome) throw new Error("another write is in flight: nothing was sent");
    if (outcome.kind === "refused") throw new Error(`refused: ${outcome.reason}`);
    if (outcome.kind === "unknown") {
      throw new Error(`outcome unknown: ${outcome.reason}. It may have applied: do not repeat it, the owner checks it`);
    }
    const orders = outcome.result.orders?.map(({ order }) => order).join(", ");
    return `Done: request ${outcome.result.request}${orders ? `, orders ${orders}` : ""}`;
  }

  /** `delegate` exists for the model only once the owner has left Read-only. */
  function enter(ctx: Context, next: Mode) {
    if (!pi.setActiveTools) return note(ctx, "this Pi cannot switch tools: the console stays read-only", "warning");
    if (fingerprint(binding) !== binding.fingerprint) {
      return note(ctx, "Churn changed since this console started: quit and run `churn console` again", "warning");
    }
    if (!registered) {
      pi.registerTool({
        name: DELEGATED_TOOLS[0]!,
        label: "Delegate",
        description: "Submits a request, answers the curator, revises a draft or hands one in, as far as the owner " +
          "allows. It does nothing else, and a refusal is final.",
        parameters: DELEGATE_PARAMETERS,
        async execute(_toolCallId, params, _signal, _onUpdate, callContext) {
          if (!callContext) throw new Error("this Pi gives the tool no context: nothing was done");
          return { content: [{ type: "text", text: await delegate(params, callContext) }], details: undefined };
        },
      });
      registered = true;
    }
    pi.setActiveTools([...TOOLS, ...DELEGATED_TOOLS]);
    mode = next;
  }

  async function chooseMode(ctx: Context) {
    const chosen = await ctx.ui.select("Assistant mode", MODES);
    const session = ctx.sessionManager.getSessionId();
    if (chosen === "Read-only") return readOnly();
    if (chosen === "Assisted") return enter(ctx, { kind: "assisted", session });
    if (chosen !== "Autopilot") return;
    const live = (await grantsNow()).filter((grant) => grant.level === "outcome" && grant.state === "active");
    if (!live.length) return note(ctx, "Autopilot needs a live grant: issue or resume one first", "warning");
    const labels = live.map(({ grantId, outcome }) => `Grant ${grantId.slice(0, 8)}: ${plain(outcome ?? "")}`);
    const picked = await ctx.ui.select("Autopilot under which grant?", [...labels, "Back"]);
    const grant = live[labels.indexOf(picked ?? "")];
    if (grant) enter(ctx, { kind: "autopilot", session, grantId: grant.grantId });
  }

  const autopilotLines = (ctx: Context, grants: GrantReport[]) => [
    AUTOPILOT,
    `Mode: ${modeName(ctx)}. A live grant lets the factory move delegated work in every mode.`,
    ...(grants.length ? grants.flatMap((grant) => ["", ...grantLines(grant)]) : ["", "No grants."]),
  ];

  const grantsNow = async () => (await read()).delegation?.grants ?? [];

  async function sendGrant(ctx: Context, operation: GrantOp) {
    const text = JSON.stringify(operation);
    texts.set(hashOf(text), text);
    const outcome = await client.grant(operation);
    if (outcome?.kind !== "applied") {
      report(ctx, outcome as Outcome | undefined);
      return false;
    }
    const { done, grantId, state, version, result } = outcome.result;
    note(ctx, done === "resolve"
      ? result === "stale" ? "the packet is out of date: nothing was done" : "the packet is resolved"
      : `done: grant ${grantId} is ${state}, version ${version}`);
    return true;
  }

  /** A whole number that the owner types, or nothing when they leave. */
  async function numberFrom(ctx: Context, title: string, hint: string, parse = (text: string) => Number(text)) {
    const typed = (await ctx.ui.input(title, hint))?.trim();
    if (typed === undefined) return undefined;
    const value = typed ? parse(typed) : Number.NaN;
    if (Number.isSafeInteger(value) && value >= 0) return value;
    note(ctx, `"${typed}" is not a number of 0 or more: nothing was sent`, "warning");
    return undefined;
  }

  const micros = (text: string) => Math.round(Number(text.replace(/^\$/, "")) * 1_000_000);
  const expiryIn = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

  /** The items that the owner switches on, one at a time; nothing when they leave. */
  async function pick(ctx: Context, title: string, items: string[]): Promise<string[] | undefined> {
    const on = new Set<string>();
    for (;;) {
      const options = items.map((item) => `${on.has(item) ? "[x]" : "[ ]"} ${item}`);
      const choice = await ctx.ui.select(title, [DONE, ...options]);
      if (choice === undefined) return undefined;
      if (choice === DONE) return items.filter((item) => on.has(item));
      const item = items[options.indexOf(choice)]!;
      if (!on.delete(item)) on.add(item);
    }
  }

  /** Every word of the grant is the owner's: nothing is filled in. */
  async function newGrant(ctx: Context) {
    const outcome = (await ctx.ui.editor("New grant: the outcome, in your words", ""))?.trim();
    if (!outcome) return;
    const wanted = await ctx.ui.editor("Criteria, one per line; put visual: before one that needs eyes", "");
    const criteria = lines(wanted ?? "").map((line, i) => {
      const visual = /^visual:/i.test(line);
      return {
        id: `c${i + 1}`,
        text: visual ? line.slice("visual:".length).trim() : line,
        check: visual ? "inspect" : "test",
        evidence: visual ? "visual" as const : "automated" as const,
      };
    });
    if (!criteria.length) return;
    const typed = lines(await ctx.ui.editor("Paths, one per line: a file or dir/**; ! before one to leave alone", "") ?? "");
    if (!typed.length) return;
    const scope = {
      paths: typed.filter((path) => !path.startsWith("!")),
      leave: typed.filter((path) => path.startsWith("!")).map((path) => path.slice(1).trim()),
    };
    const actions = await pick(ctx, "Permissions", PERMISSIONS);
    if (!actions) return;
    const choices = await pick(ctx, "Choices it may make for you", CHOICE_KINDS);
    if (!choices) return;
    const retries = await numberFrom(ctx, "Retries for each piece of work", "a number");
    if (retries === undefined) return;
    const concurrent = await numberFrom(ctx, "Pieces of work at once", "a number");
    if (concurrent === undefined) return;
    const hours = await numberFrom(ctx, "Hours until the grant expires", "a number");
    if (hours === undefined) return;
    const money = (await ctx.ui.input("Monetary ceiling in dollars", "leave empty for none"))?.trim();
    if (money === undefined) return;
    const ceilingMicros = money ? micros(money) : null;
    if (ceilingMicros !== null && !(Number.isSafeInteger(ceilingMicros) && ceilingMicros >= 0)) {
      return note(ctx, `"${money}" is not an amount: nothing was sent`, "warning");
    }
    const input = {
      level: "outcome" as const, outcome, criteria, scope, actions, choices,
      limits: { retries, concurrent, ceilingMicros }, expiresAt: expiryIn(hours),
    };
    const shown = [
      "New grant, not issued",
      `Project: ${binding.repo}`,
      ...termLines(input),
      ceilingLine(ceilingMicros),
      `Expires: ${input.expiresAt}`,
    ];
    if (!(await show(ctx, widths, shown))) return;
    // Cancel is first, so that a second Enter cannot issue.
    if (await ctx.ui.select("Issue this grant?", [CANCEL, ISSUE]) !== ISSUE) return;
    await sendGrant(ctx, { op: "issue", input });
  }

  /** The limits and expiry that the owner changes; an empty answer keeps one as it is. */
  async function adjustments(ctx: Context, grant: GrantReport) {
    const { retries, concurrent, ceilingMicros } = grant.limits;
    const ask = async (title: string, now: string) => (await ctx.ui.input(`${title} (now ${now})`, "empty keeps it"))?.trim();
    const answers = [
      await ask("Retries for each piece of work", String(retries)),
      await ask("Pieces of work at once", String(concurrent)),
      await ask("Hours from now until it expires", grant.expiresAt),
      await ask("Monetary ceiling in dollars, or none", ceilingMicros === null ? "none" : dollars(ceilingMicros)),
    ];
    if (answers.some((answer) => answer === undefined)) return undefined;
    const [r, c, hours, money] = answers as string[];
    const limits: Limits = {
      retries: r ? Number(r) : retries,
      concurrent: c ? Number(c) : concurrent,
      ceilingMicros: !money ? ceilingMicros : money === "none" ? null : micros(money),
    };
    const whole = (value: number) => Number.isSafeInteger(value) && value >= 0;
    const ceiling = limits.ceilingMicros;
    if (![limits.retries, limits.concurrent, hours ? Number(hours) : 0].every(whole) || (ceiling !== null && !whole(ceiling))) {
      note(ctx, "not a number of 0 or more: nothing was sent", "warning");
      return undefined;
    }
    return { limits, ...(hours ? { expiresAt: expiryIn(Number(hours)) } : {}) };
  }

  async function openGrant(ctx: Context, grant: GrantReport) {
    const { grantId, version, state } = grant;
    const actions = state === "active" ? ["Pause", "Adjust limits", "Revoke"]
      : state === "paused" ? ["Resume", "Adjust limits", "Revoke"]
      : [];
    const action = await ctx.ui.select(`Grant ${grantId.slice(0, 8)}: ${state}`, [...actions, "Back"]);
    if (!action || action === "Back") return;
    let operation: GrantOp;
    let change = "";
    if (action === "Adjust limits") {
      const changes = await adjustments(ctx, grant);
      if (!changes) return;
      const { limits, expiresAt } = changes;
      change = `\nLimits: ${limits.retries} retries, ${limits.concurrent} at once\n${ceilingLine(limits.ceilingMicros)}` +
        `\nExpires: ${expiresAt ?? grant.expiresAt}`;
      operation = { op: "adjust", grantId, version, ...changes };
    } else {
      operation = { op: action.toLowerCase() as "pause" | "resume" | "revoke", grantId, version };
    }
    const sure = await ctx.ui.confirm(`${action}?`,
      `Project: ${binding.repo}\nGrant: ${grantId}\nVersion: ${version}${change}`);
    if (!sure || !(await sendGrant(ctx, operation))) return;
    if (action === "Pause" || action === "Revoke") {
      const running = (await grantsNow()).find((found) => found.grantId === grantId)?.inFlight ?? [];
      note(ctx, running.length
        ? `still in flight: ${running.map(({ kind, subject }) => `${kind} ${subject}`).join(", ")}`
        : "nothing is in flight");
    }
  }

  async function openPacket(ctx: Context, { id, subject, stateKey, body }: GrantReport["packets"][number]) {
    if (!(await show(ctx, widths, [`Packet ${id}`, `About ${subject}`, "", ...linesOf(body)]))) return;
    const options = body.choices.map(({ id, consequence }) => `${id}: ${consequence}`);
    const chosen = await ctx.ui.select(`Packet ${id.slice(0, 8)}`, [...options, "Back"]);
    const choice = body.choices[options.indexOf(chosen ?? "")]?.id;
    if (!choice) return;
    if (!(await ctx.ui.confirm(`${choice}?`, `Project: ${binding.repo}\nPacket: ${id}\nAbout: ${subject}`))) return;
    await sendGrant(ctx, { op: "resolve", packetId: id, stateKey, choice });
  }

  async function autopilot(ctx: Context) {
    for (;;) {
      const grants = await grantsNow();
      if (!(await show(ctx, widths, autopilotLines(ctx, grants)))) return;
      const items: Item[] = [
        [`Mode: ${modeName(ctx)}`, chooseMode],
        [NEW_GRANT, newGrant],
        ...grants.map((grant): Item => (
          [`Grant ${grant.grantId.slice(0, 8)}: ${grant.state}`, (ctx) => openGrant(ctx, grant)]
        )),
        ...grants.flatMap(({ packets }) => packets.map((packet): Item => (
          [`Packet ${packet.id.slice(0, 8)} [${packet.subject.slice(0, 8)}]`, (ctx) => openPacket(ctx, packet)]
        ))),
      ];
      const choice = await ctx.ui.select(AUTOPILOT, [...items.map(([label]) => label), "Back"]);
      const open = items.find(([label]) => label === choice)?.[1];
      if (!open) return;
      await open(ctx);
    }
  }

  async function openUnknown(ctx: Context, operation: Operation) {
    const { command, request, revision, origin, textHash, at, key } = operation;
    const title = `${command}, sent ${at}: outcome unknown\nRequest: ${request ?? "new"}\nOrigin: ${origin}`;
    // After a restart a grant's text is gone: the owner looks at what is there, and drops the record.
    // What the assistant sent is never sent again from here.
    const gone = command === "delegate-run" || (command === "grant-run" && !texts.has(textHash!));
    if (gone) await show(ctx, widths, autopilotLines(ctx, await grantsNow()));
    const action = await ctx.ui.select(title, gone ? [DROP, "Back"] :[RETRY, DROP, "Back"]);
    if (action === DROP) {
      const sure = await ctx.ui.confirm(`${DROP}?`,
        "Its key is lost. The write may have applied: look at the floor before you send it again.");
      if (sure) client.forget(key);
      return;
    }
    if (action !== RETRY) return;
    if (command === "grant-run") {
      if (!(await ctx.ui.confirm(`${RETRY}?`, `Project: ${binding.repo}\n${texts.get(textHash!)}`))) return;
      return void await sendGrant(ctx, JSON.parse(texts.get(textHash!)!));
    }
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
    readOnly,
    /** The name of the mode, or nothing in Read-only. */
    delegating: (ctx: Context) => (current(ctx).kind === "read-only" ? undefined : modeName(ctx)),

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
            [AUTOPILOT, autopilot],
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
