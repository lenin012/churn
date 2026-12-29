// `account`: where the tokens of three recent build reviews went. `select`: which landed changes to replay. `prepare`:
// their fixture repositories and briefs, in private scratch. Reads a reviewer attempt's brief.md, attempt.json and the
// transcript that attempt.json names, and only lists directories otherwise. Prints no message text.
// `run <S1..S3> <A|B>`: one paid replay (C is refused), reserved in REPORT.md's ledger first. `ledger`: checks and totals it.
// `selfcheck`: proves the stop rule and the setups with no model call. `summary`: the savings and coverage tables.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync,
  rmSync, writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { zstdDecompressSync } from "node:zlib";
import { createClaudeCodeAdapter } from "../../packages/agents/src/claude-code.ts";
import { readDirection } from "../../packages/agents/src/direction.ts";
import { orderGit } from "../../packages/cli/src/order-git.ts";
import { agentDir, isolation, spawnPi } from "../../packages/cli/src/pi.ts";
import { changeId } from "../../packages/cli/src/review.ts";
import type { Role } from "../../packages/contracts/src/index.ts";
import { directorySource, loadDefinition } from "../../packages/definition/src/index.ts";
import {
  DIFF_ARGS, fileTools, offeredTools, PI_MODEL, PRICES, price, rates as card, TOOLS, type PiConfig, type Usage, worstCase,
} from "./pi-reviewer.ts";

const orders = process.env.LEAN_ORDERS_DIR ?? join(homedir(), ".local/state/churn/projects/churn/orders");
// Later reviews would otherwise change the selection.
const cutoff = "2026-12-29T03:30:00Z";
const stageText = readFileSync(new URL("../../.factory/stages/review.md", import.meta.url), "utf8").trim();
const report = new URL("./REPORT.md", import.meta.url);

const short = (path: string) => path.replace(homedir(), "~");
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const count = (n: number) => Math.round(n).toLocaleString("en-US");
const table = (head: string[], rows: (string | number)[][]) =>
  [head, head.map(() => "---"), ...rows]
    .map((row) => `| ${row.map((v) => (typeof v === "number" ? count(v) : v)).join(" | ")} |`)
    .join("\n");

// Fitted to the CLI's own costUSD for Opus 5.6, in US$ per million tokens; `reconcile` checks it. Not an official list.
const rates = { input: 4, output: 20, read: 0.2, write1h: 8 };
// Not fitted: no review wrote at this rate. From the price card.
const write5mRate = PRICES["claude-opus-5-6"]!.write5m;

function select() {
  const found = [];
  for (const order of readdirSync(orders)) {
    const attempts = join(orders, order, "attempts");
    if (!existsSync(attempts)) continue;
    const names = readdirSync(attempts);
    for (const name of names.filter((n) => n.startsWith("reviewer-"))) {
      const dir = join(attempts, name);
      if (!existsSync(join(dir, "attempt.json")) || !existsSync(join(dir, "brief.md"))) continue;
      const attempt = JSON.parse(readFileSync(join(dir, "attempt.json"), "utf8"));
      if (attempt.startedAt > cutoff) continue;
      const brief = readFileSync(join(dir, "brief.md"), "utf8");
      const stage = brief.includes(`## Stage: review\n\n${stageText}`);
      // The integration lane shares review.md; its orders are the ones an `integration` role built.
      const lane = !stage ? "other stage text" : names.some((n) => n.startsWith("integration-")) ? "integration lane" : "build";
      const completed = existsSync(join(dir, "attempt-result.json"));
      found.push({ dir, attempt, brief, lane, completed });
    }
  }
  found.sort((a, b) => b.attempt.startedAt.localeCompare(a.attempt.startedAt));
  const chosen = found.filter((f) => f.lane === "build" && f.completed).slice(0, 3);
  const passedOver = found.slice(0, found.indexOf(chosen.at(-1)!)).filter((f) => !chosen.includes(f));
  return { chosen, passedOver };
}

const textOf = (content: any): string =>
  typeof content === "string" ? content : content.map((c: any) => c.text ?? JSON.stringify(c)).join("");

function label(use: { name: string; input: any }, refused: boolean, failed: boolean) {
  const command: string = use.input.command ?? "";
  let what = use.name;
  if (use.name === "Read") what = `Read ${use.input.file_path.split("/").at(-1)}`;
  else if (use.name === "Bash") {
    if (/ diff --cached .*main$/.test(command)) what = "Bash: full review diff";
    else if (/ diff --cached /.test(command)) what = /--stat/.test(command) ? "Bash: diff --stat" : "Bash: filtered diff";
    else what = `Bash: ${command.split(" ")[0]}`;
    if (/ diff --cached .*\| grep.*; cat /.test(command)) what = "Bash: filtered diff + cat";
  }
  return `${what}${refused ? " (refused)" : failed ? " (failed)" : ""}`;
}

async function read({ dir, attempt, brief }: ReturnType<typeof select>["chosen"][number]) {
  const lines = readFileSync(attempt.transcriptPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const sidechain = lines.filter((e) => e.isSidechain).length;
  const entries = lines.filter((e) => !e.isSidechain);
  const messages = new Map<string, { usage: any; model: string; uses: any[] }>();
  const results = new Map<string, { chars: number; text: string; refused: boolean; failed: boolean }>();
  for (const e of entries) {
    const content = e.message?.content;
    if (e.type === "assistant") {
      const m = messages.get(e.message.id) ?? { usage: {}, model: e.message.model, uses: [] as any[] };
      m.usage = e.message.usage;
      m.uses.push(...content.filter((b: any) => b.type === "tool_use"));
      messages.set(e.message.id, m);
    } else if (e.type === "user" && Array.isArray(content)) {
      for (const b of content.filter((b: any) => b.type === "tool_result")) {
        const text = textOf(b.content);
        const refused = e.toolDenialKind === "permission-rule";
        results.set(b.tool_use_id, { chars: text.length, text, refused, failed: b.is_error === true });
      }
    }
  }
  const requests = entries.filter((e) => e.type === "api-request");
  if (requests.length !== messages.size) throw new Error(`${attempt.id}: requests and messages do not match`);
  const blobs = new Map(entries.filter((e) => e.type === "api-request-blob").map((e) => [e.hash, e.message]));

  let previous: { context: number; output: number; uses: any[] } | undefined;
  const calls = [...messages.values()].map((m, i) => {
    const u = m.usage;
    const write5m = u.cache_creation?.ephemeral_5m_input_tokens;
    const write1h = u.cache_creation?.ephemeral_1h_input_tokens;
    if (write5m + write1h !== u.cache_creation_input_tokens) throw new Error(`${attempt.id}: cache writes do not add up`);
    const context = u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens;
    // What this request added that the model did not write: tool results and the harness's system messages.
    const items: { name: string; chars: number; refused?: boolean; text?: string }[] = [];
    for (const use of previous?.uses ?? []) {
      const r = results.get(use.id);
      if (r) items.push({ name: label(use, r.refused, r.failed), chars: r.chars, refused: r.refused, text: r.text });
    }
    if (previous) {
      for (const hash of requests[i].tail) {
        const blob = blobs.get(hash);
        if (blob?.role !== "system") continue;
        for (const c of blob.content) {
          if (c.type === "tool_addition") items.push({ name: `tool schema: ${c.tool.definition.name}`, chars: JSON.stringify(c.tool).length });
          else items.push({ name: "harness system message", chars: c.text.length });
        }
      }
    }
    const added = previous ? context - previous.context : undefined;
    const other = previous ? added! - previous.output : undefined;
    const chars = sum(items.map((x) => x.chars));
    const call = {
      input: u.input_tokens as number,
      read: u.cache_read_input_tokens as number,
      write5m: write5m as number,
      write1h: write1h as number,
      output: u.output_tokens as number,
      thinking: u.output_tokens_details?.thinking_tokens as number,
      context,
      added,
      previousOutput: previous?.output,
      other,
      items: items.map((x) => ({ ...x, tokens: (other! * x.chars) / chars })),
      model: m.model,
    };
    previous = { context, output: u.output_tokens, uses: m.uses };
    return call;
  });

  const total = {
    input: sum(calls.map((c) => c.input)),
    read: sum(calls.map((c) => c.read)),
    write5m: sum(calls.map((c) => c.write5m)),
    write1h: sum(calls.map((c) => c.write1h)),
    output: sum(calls.map((c) => c.output)),
  };
  const direction = (await readDirection(attempt.transcriptPath))!;
  const t = direction.tokens!;
  if (t.input !== total.input || t.cacheRead !== total.read || t.output !== total.output || t.cacheCreation !== total.write5m + total.write1h)
    throw new Error(`${attempt.id}: per-call usage does not add up to direction.ts's totals`);
  const refused = [...results.values()].filter((r) => r.refused).length;
  if (refused !== direction.refusedCalls) throw new Error(`${attempt.id}: refused calls differ from direction.ts`);

  const state = entries.findLast((e) => e.type === "cost-state");
  const models = state.modelUsage as Record<string, any>;
  const main = models[calls[0]!.model];
  const price = (input: number, output: number, read: number, write: number) =>
    (input * rates.input + output * rates.output + read * rates.read + write * rates.write1h) / 1e6;
  const fitted = price(main.inputTokens, main.outputTokens, main.cacheReadInputTokens, main.cacheCreationInputTokens);
  if (main.cacheCreationEphemeral5mInputTokens !== 0 || Math.abs(fitted - main.costUSD) > 1e-9)
    throw new Error(`${attempt.id}: the fitted rates do not give the recorded cost`);
  const residual = {
    input: main.inputTokens - total.input,
    read: main.cacheReadInputTokens - total.read,
    write: main.cacheCreationInputTokens - total.write5m - total.write1h,
    output: main.outputTokens - total.output,
  };

  return {
    dir,
    attempt,
    brief,
    entries,
    calls,
    total,
    sidechain,
    refused,
    residual: { ...residual, cost: price(residual.input, residual.output, residual.read, residual.write) },
    cost: state.totalCostUSD as number,
    mainCost: main.costUSD as number,
    helperCost: sum(Object.entries(models).filter(([name]) => name !== calls[0]!.model).map(([, m]) => m.costUSD)),
    seconds: state.totalDuration / 1000,
  };
}
type Review = Awaited<ReturnType<typeof read>>;

/** Splits the first request by characters, inside the two totals that the cache counters give. */
function firstCall({ entries, calls }: Review) {
  const shape = entries.find((e) => e.type === "api-request-shape").shape;
  const request = entries.find((e) => e.type === "api-request");
  const blobs = new Map(entries.filter((e) => e.type === "api-request-blob").map((e) => [e.hash, e.message]));
  const [user, system] = request.tail.map((hash: string) => blobs.get(hash));
  const appended: string = shape.system.at(-1).text;
  const at = (text: string, needle: string) => {
    const i = text.indexOf(needle);
    if (i < 0) throw new Error(`no "${needle}" in the request`);
    return i;
  };
  const agents = at(appended, "# AGENTS.md\n");
  const role = at(appended, "You review a change as a strict maintainer.");
  const shell = at(appended, "# Shell commands\n");
  const reminders: string = system.content[0].text;
  const memoryEnd = at(reminders, "\n# Environment\n");
  const mcpStart = at(reminders, "# MCP Server Instructions");
  const mcpEnd = at(reminders, "The following skills are available");
  const mcpNames = sum(reminders.split("\n").filter((l) => l.startsWith("mcp__")).map((l) => l.length + 1));
  const start: string = user.content.at(-1).text;
  if (!start.startsWith("Read the brief at ")) throw new Error("the start message is not last");

  const tools = shape.tools.filter((t: any) => !t.defer_loading).map((t: any) => [t.name, JSON.stringify(t).length] as const);
  const prefixChars = sum(shape.system.map((s: any) => s.text.length)) + sum(tools.map(([, n]: any) => n));
  const messageChars = reminders.length + sum(user.content.map((c: any) => c.text.length));
  const first = calls[0]!;
  const messageTokens = first.input + first.write5m + first.write1h;
  const inPrefix = (chars: number) => ({ chars, tokens: (first.read * chars) / prefixChars });
  const inMessages = (chars: number) => ({ chars, tokens: (messageTokens * chars) / messageChars });
  const named = [
    ["AGENTS.md", inPrefix(role - agents)],
    ["role instructions", inPrefix(shell - role)],
    ["shell rules", inPrefix(appended.length - shell)],
    ["session-start memory text", inMessages(memoryEnd)],
    ["MCP: server instructions and tool names (no MCP schema loaded)", inMessages(mcpEnd - mcpStart + mcpNames)],
    ["start message", inMessages(start.length)],
  ] as const;
  const rest = {
    chars: prefixChars + messageChars - sum(named.map(([, v]) => v.chars)),
    tokens: first.context - sum(named.map(([, v]) => v.tokens)),
  };
  return {
    parts: [...named, ["remainder: Claude Code prompt, built-in tools, other reminders", rest] as const],
    tools: tools.map(([name, chars]: [string, number]) => ({ name, ...inPrefix(chars) })),
    measured: { prefix: first.read, messages: messageTokens },
    charsPerToken: { prefix: prefixChars / first.read, messages: messageChars / messageTokens },
  };
}

/** The two copies a reviewer may get: the diff fetched again, and the plan the brief holds twice. */
function copies(review: Review) {
  const { brief, calls } = review;
  const diff = /^## Diff\n[\s\S]*?^(`{3,})diff\n([\s\S]*?)\n\1$/m.exec(brief)?.[2];
  const planReport = /^### plan\n\n(?:Full result:.*\n\n)?([\s\S]*?)^### implement/m.exec(brief)?.[1]?.trim();
  const planSection = /^## Plan\n([\s\S]*?)^## Diff/m.exec(brief)?.[1]?.trim();
  if (!diff || !planReport || !planSection) throw new Error(`${review.attempt.id}: brief sections not found`);
  // A token written at call n is read again by every later request, the unrecorded one included.
  const laterReads = (n: number) => calls.length - 1 - n + (review.residual.read > 0 ? 1 : 0);
  const usd = (tokens: number, n: number) => (tokens * (rates.write1h + rates.read * laterReads(n))) / 1e6;

  const fetched = calls.flatMap((c, n) => c.items.filter((x) => x.name === "Bash: full review diff").map((x) => ({ ...x, n })));
  const briefAt = calls.findIndex((c) => c.items.some((x) => x.name === "Read brief.md"));
  const briefItem = calls[briefAt]!.items.find((x) => x.name === "Read brief.md")!;
  const planTokens = (briefItem.tokens * planSection.length) / briefItem.chars;
  return {
    diffChars: diff.length,
    fetches: fetched.map((x) => ({ chars: x.chars, same: x.text!.trim() === diff.trim(), tokens: x.tokens, usd: usd(x.tokens, x.n) })),
    filtered: calls.flatMap((c) => c.items.filter((x) => /filtered diff|diff --stat/.test(x.name))),
    planSame: planReport === planSection,
    planChars: planSection.length,
    planTokens,
    planUsd: usd(planTokens, briefAt),
  };
}

async function account() {
  const { chosen, passedOver } = select();
  const reviews = await Promise.all(chosen.map(read));
  const names = reviews.map((r) => `R${reviews.indexOf(r) + 1}`);
  const out: string[] = [];
  const section = (title: string, ...body: string[]) => out.push(`### ${title}`, ...body);

  section(
    "Selection",
    table(
      ["", "attempt", "started (UTC)", "model", "review outcome source"],
      reviews.map((r, i) => [names[i]!, `\`${r.attempt.id}\``, r.attempt.startedAt, r.calls[0]!.model, "`attempt-result.json` exists (not read)"]),
    ),
    reviews.map(
      (r, i) => `- ${names[i]}: \`${short(r.dir)}/{attempt.json,brief.md}\`, transcript \`${r.attempt.transcriptPath.split("/").at(-1)}\` in \`~/.claude/projects\``,
    ).join("\n"),
    `\nNewer reviews passed over: ${passedOver.map((f) => `\`${f.attempt.id}\` (${f.lane})`).join(", ")}.`,
  );

  section(
    "Totals per review (measured)",
    table(
      ["", "model calls", "fresh input", "cache read", "cache write 5m", "cache write 1h", "output", "of it thinking", "refused calls", "sidechain lines"],
      reviews.map((r, i) => [
        names[i]!, r.calls.length, r.total.input, r.total.read, r.total.write5m, r.total.write1h, r.total.output,
        sum(r.calls.map((c) => c.thinking)), r.refused, r.sidechain,
      ]),
    ),
  );

  section(
    "Transcript against the session's `cost-state` (measured; the unrecorded request is their difference)",
    table(
      ["", "unrecorded: input", "cache read", "cache write", "output", "cost US$ (fitted rates)", "Opus cost US$", "other model US$", "session US$", "wall seconds"],
      reviews.map((r, i) => [
        names[i]!, r.residual.input, r.residual.read, r.residual.write, r.residual.output, r.residual.cost.toFixed(4),
        r.mainCost.toFixed(4), r.helperCost.toFixed(4), r.cost.toFixed(4), r.seconds.toFixed(0),
      ]),
    ),
  );

  const firsts = reviews.map(firstCall);
  const usd = (tokens: number, rate: number) => ((tokens * rate) / 1e6).toFixed(4);
  section(
    "Opus cost by token kind (fitted rates on measured tokens; the last row is estimated)",
    table(
      ["", ...names],
      [
        ["cache write, 1h", ...reviews.map((r) => usd(r.total.write1h, rates.write1h))],
        ["cache read", ...reviews.map((r) => usd(r.total.read, rates.read))],
        ["output", ...reviews.map((r) => usd(r.total.output, rates.output))],
        ["fresh input", ...reviews.map((r) => usd(r.total.input, rates.input))],
        ["unrecorded request", ...reviews.map((r) => r.residual.cost.toFixed(4))],
        ["total", ...reviews.map((r) => r.mainCost.toFixed(4))],
        [
          "of it: built-in tool schemas, read from cache",
          ...reviews.map((r, i) => usd(sum(firsts[i]!.tools.map((t: any) => t.tokens)) * (r.calls.length + (r.residual.read > 0 ? 1 : 0)), rates.read)),
        ],
      ],
    ),
  );

  for (const [i, r] of reviews.entries()) {
    section(
      `${names[i]} per call`,
      table(
        ["call", "fresh input", "cache read", "write 5m", "write 1h", "output", "context (measured)", "added (measured)", "of it the model's last output (measured)", "other (derived)", "follows a refusal"],
        r.calls.map((c, n) => [
          n + 1, c.input, c.read, c.write5m, c.write1h, c.output, c.context, c.added ?? "n/a", c.previousOutput ?? "n/a", c.other ?? "n/a",
          c.items.some((x) => x.refused) ? "yes" : "no",
        ]),
      ),
      "",
      table(
        ["call", "what the call added besides the model's output", "characters (measured)", "tokens (estimated)"],
        r.calls.flatMap((c, n) => c.items.map((x) => [n + 1, x.name, x.chars, x.tokens])),
      ),
      `\nCharacters per token of those additions: ${r.calls.slice(1).map((c) => (sum(c.items.map((x) => x.chars)) / c.other!).toFixed(1)).join(", ")} (calls 2 on).`,
    );
  }

  section(
    "First call: the two measured totals",
    table(
      ["", "context", "read from cache (tools + system)", "not read from cache (messages)", "chars/token, prefix", "chars/token, messages"],
      reviews.map((r, i) => [
        names[i]!, r.calls[0]!.context, firsts[i]!.measured.prefix, firsts[i]!.measured.messages,
        firsts[i]!.charsPerToken.prefix.toFixed(2), firsts[i]!.charsPerToken.messages.toFixed(2),
      ]),
    ),
  );
  section(
    "First call by component (tokens estimated; characters measured)",
    table(
      ["component", ...names.flatMap((n) => [`${n} chars`, `${n} tokens`])],
      firsts[0]!.parts.map(([name], p) => [name, ...firsts.flatMap((f) => [f.parts[p]![1].chars, f.parts[p]![1].tokens])]),
    ),
  );
  section(
    "Built-in tool schemas in the first call (R1; tokens estimated, inside the remainder)",
    table(
      ["tool", "characters", "tokens"],
      [
        ...[...firsts[0]!.tools].sort((a, b) => b.chars - a.chars).map((t) => [t.name, t.chars, t.tokens]),
        ["all", sum(firsts[0]!.tools.map((t: any) => t.chars)), sum(firsts[0]!.tools.map((t: any) => t.tokens))],
      ],
    ),
  );

  // What the first call read, had it had to be written instead.
  const cold = (r: Review, write: number) => (r.calls[0]!.read * (write - rates.read)) / 1e6;
  const at5m = (r: Review) => r.mainCost - ((r.total.write1h + r.residual.write) * (rates.write1h - write5mRate)) / 1e6;
  section(
    "The same reviews at 5-minute cache writes (counterfactual, Opus US$)",
    table(
      ["", "as billed (1h)", "5m, same cache reads", "1h, first call cold", "5m, first call cold"],
      reviews.map((r, i) => [
        names[i]!, r.mainCost.toFixed(4), at5m(r).toFixed(4), (r.mainCost + cold(r, rates.write1h)).toFixed(4),
        (at5m(r) + cold(r, write5mRate)).toFixed(4),
      ]),
    ),
  );

  const doubled = reviews.map(copies);
  section(
    "Second copy of the diff",
    table(
      ["", "diff in brief (chars)", "full fetches", "fetched chars", "same text", "tokens (estimated)", "US$ (estimated)", "filtered or failed diff commands (chars)"],
      doubled.map((d, i) => [
        names[i]!, d.diffChars, d.fetches.length,
        d.fetches.length ? sum(d.fetches.map((f) => f.chars)) : "none",
        d.fetches.length ? d.fetches.map((f) => (f.same ? "yes" : "no")).join(", ") : "n/a",
        d.fetches.length ? sum(d.fetches.map((f) => f.tokens)) : "none",
        d.fetches.length ? sum(d.fetches.map((f) => f.usd)).toFixed(4) : "none",
        d.filtered.map((x) => `${x.name} ${x.chars}`).join("; ") || "none",
      ]),
    ),
  );
  section(
    "Second copy of the plan in the brief",
    table(
      ["", "plan section (chars)", "same text as the plan report", "tokens (estimated)", "US$ (estimated)"],
      doubled.map((d, i) => [names[i]!, d.planChars, d.planSame ? "yes" : "no", d.planTokens, d.planUsd.toFixed(4)]),
    ),
  );
  return out.join("\n\n").replace(/\n\n\n+/g, "\n\n");
}

// `main` when the sample was fixed: later landings would change it.
const pin = "b00a89c";
const sampleSize = 5;
const root = fileURLToPath(new URL("../../", import.meta.url));
const scratch = process.env.LEAN_SCRATCH ?? join(tmpdir(), "lean-reviewer");
const repoGit = (...args: string[]) => orderGit(["-C", root, ...args], { encoding: "utf8", maxBuffer: Infinity });
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** The lowest-numbered reviewer attempt of an order, if it can be replayed as a first build review. */
function firstReview(order: string, stageTexts: string[]) {
  const attempts = join(orders, order, "attempts");
  const names = existsSync(attempts) ? readdirSync(attempts) : [];
  const reviewers = names.filter((n) => n.startsWith("reviewer-")).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  if (!reviewers.length) return { order, excluded: "no reviewer attempt" };
  const dir = join(attempts, reviewers[0]!);
  if (!existsSync(join(dir, "attempt.json")) || !existsSync(join(dir, "brief.md"))) return { order, excluded: "no attempt.json or brief.md" };
  const attempt = JSON.parse(readFileSync(join(dir, "attempt.json"), "utf8"));
  const brief = readFileSync(join(dir, "brief.md"), "utf8");
  const found = { order, attempt, brief };
  if (attempt.startedAt > cutoff) return { ...found, excluded: "started after the cutoff" };
  if (!stageTexts.some((text) => brief.includes(`## Stage: review\n\n${text}\n\n`))) return { ...found, excluded: "other stage text" };
  if (names.some((n) => n.startsWith("integration-"))) return { ...found, excluded: "integration lane" };
  const outsideDiff = brief.replace(/^(`{3,})diff\n[\s\S]*?\n\1$/gm, "");
  if (/^## (The previous review|The fix diff|The owner's directions)$/m.test(outsideDiff)) return { ...found, excluded: "repeat review" };
  if (!attempt.review?.change) return { ...found, excluded: "no recorded change identity" };
  if (!existsSync(attempt.transcriptPath)) return { ...found, excluded: "no transcript" };
  let verdict: string | undefined;
  for (const line of readFileSync(attempt.transcriptPath, "utf8").split("\n").filter(Boolean)) {
    const e = JSON.parse(line);
    if (e.type !== "assistant" || e.isSidechain) continue;
    for (const b of e.message.content) verdict = (b.type === "text" && /^OUTCOME: (\w+)\s*$/m.exec(b.text)?.[1]) || verdict;
  }
  if (verdict !== "approve" && verdict !== "changes_requested") return { ...found, excluded: `verdict ${verdict ?? "not found"}` };
  return { ...found, verdict: verdict as string, excluded: undefined };
}

/** Every order landed at `pin`, and the eligible ones in sample order: findings first, then the newest. */
function candidates() {
  const landed = [...new Set([...repoGit("log", pin, "--format=%B").matchAll(/^Work order (\S+), attempt /gm)].map((m) => m[1]!))];
  const stageTexts = repoGit("log", pin, "--format=%H", "--", ".factory/stages/review.md")
    .split("\n").filter(Boolean)
    .map((commit) => repoGit("show", `${commit}:.factory/stages/review.md`).trim());
  const all = landed.map((order) => firstReview(order, stageTexts));
  const eligible = all.flatMap((c) => (c.excluded === undefined && "verdict" in c ? [c] : []));
  eligible.sort((a, b) =>
    Number(b.verdict === "changes_requested") - Number(a.verdict === "changes_requested") ||
    b.attempt.startedAt.localeCompare(a.attempt.startedAt));
  return { landed, all, eligible };
}
type Candidate = ReturnType<typeof candidates>["eligible"][number];

function selection() {
  const { landed, all, eligible } = candidates();
  const reasons = new Map<string, number>();
  for (const c of all) if (c.excluded) reasons.set(c.excluded, (reasons.get(c.excluded) ?? 0) + 1);
  return [
    `${landed.length} orders landed at \`${pin}\`; ${eligible.length} have an eligible first review.`,
    table(["excluded because", "orders"], [...reasons].sort((a, b) => b[1] - a[1])),
    table(
      ["rank", "order", "review", "verdict", "started (UTC)"],
      eligible.map((c, i) => [String(i + 1), `\`${c.order}\``, c.attempt.id.split("/").slice(1).join("/"), c.verdict, c.attempt.startedAt]),
    ),
  ].join("\n\n");
}

/** The starting point is the parent of the order's first commit under the reviewed one. */
function startOf({ order, attempt }: Candidate) {
  const log = repoGit("log", "--first-parent", "--max-count=200", "--format=%H%x00%B%x01", attempt.base);
  const commits = log.split("\x01\n").filter(Boolean).map((entry) => entry.split("\x00") as [string, string]);
  const own = commits.findIndex(([, body]) => !body.includes(`Work order ${order}, attempt `));
  return own > 0 ? { start: commits[own]![0], own } : undefined;
}

/** A shallow repository that holds the reviewed commit, its starting point as `main`, and the order's commits between. */
function build(candidate: Candidate) {
  const { order, attempt, brief } = candidate;
  const exists = (() => {
    try {
      repoGit("cat-file", "-e", `${attempt.base}^{commit}`);
      return true;
    } catch {
      return false;
    }
  })();
  if (!exists) return { failed: "reviewed commit is gone" };
  const range = startOf(candidate);
  if (!range) return { failed: "no commit of the order under the reviewed one" };

  const dir = join(scratch, "fixtures", order);
  const repo = join(dir, "repo");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(repo, { recursive: true, mode: 0o700 });
  const git = (...args: string[]) => orderGit(["-C", repo, ...args], { encoding: "utf8", maxBuffer: Infinity });
  git("init", "--quiet", `--initial-branch=${attempt.branch}`);
  const source = repoGit("rev-parse", "--path-format=absolute", "--git-common-dir").trim();
  git("fetch", "--quiet", "--no-tags", `--depth=${range.own + 1}`, `file://${source}`, attempt.base);
  git("reset", "--quiet", "--hard", attempt.base);
  git("update-ref", "refs/heads/main", range.start);
  // It names the source repository.
  rmSync(join(repo, ".git/FETCH_HEAD"));

  const commits = git("cat-file", "--batch-all-objects", "--batch-check=%(objecttype)").split("\n").filter((t) => t === "commit").length;
  if (commits !== range.own + 1) return { failed: `${commits} commits in the fixture, not ${range.own + 1}` };
  const identity = changeId(repo, "main");
  if (identity !== attempt.review.change) return { failed: "change identity differs" };

  const stage = /## Stage: review\n\n([\s\S]*?)\n\nInputs: /.exec(brief)![1]!;
  const replayed = brief.replace(`## Stage: review\n\n${stage}\n\n`, () => `## Stage: review\n\n${stageText}\n\n`);
  writeFileSync(join(dir, "brief.md"), replayed, { mode: 0o600 });
  const diff = git(
    "--no-pager", "diff", "--cached", "--no-ext-diff", "--no-textconv", "--submodule=short", "--merge-base", "--end-of-options", "main",
  );
  const inBrief = /^## Diff\n[\s\S]*?^(`{3,})diff\n([\s\S]*?)\n\1$/m.exec(brief)?.[2];
  return {
    failed: undefined,
    start: range.start,
    own: range.own,
    identity,
    hash: sha256(replayed),
    bytes: Buffer.byteLength(replayed),
    replaced: stage !== stageText,
    sameDiff: diff.trim() === inBrief?.trim(),
  };
}

function prepare() {
  if (!join(scratch, "/").startsWith("/") || join(scratch, "/").startsWith(root)) throw new Error("the scratch directory must be outside the repository");
  mkdirSync(scratch, { recursive: true, mode: 0o700 });
  chmodSync(scratch, 0o700);
  const rows: string[][] = [];
  const dropped: string[][] = [];
  for (const candidate of candidates().eligible) {
    if (rows.length === sampleSize) break;
    const built = build(candidate);
    if (built.failed !== undefined) {
      dropped.push([`\`${candidate.order}\``, built.failed]);
      rmSync(join(scratch, "fixtures", candidate.order), { recursive: true, force: true });
      continue;
    }
    rows.push([
      `S${rows.length + 1}`, `\`${candidate.order}\``, candidate.verdict, `\`${built.start.slice(0, 10)}\``,
      `\`${candidate.attempt.base.slice(0, 10)}\``, String(built.own), `match \`${built.identity.slice(6, 18)}\``,
      built.sameDiff ? "yes" : "no", `\`${built.hash}\``, count(built.bytes), built.replaced ? "yes" : "no",
    ]);
  }
  const output = [
    table(
      ["", "order", "first verdict", "start (`main`)", "reviewed", "order commits", "change identity", "diff equals brief's", "replayed brief SHA-256", "brief bytes", "stage text replaced"],
      rows,
    ),
    dropped.length ? table(["passed over", "why"], dropped) : "No eligible review ranked above the last one was passed over.",
  ].join("\n\n");
  if (rows.length < 3) throw new Error(`${output}\n\nonly ${rows.length} fixtures match: launch no replay`);
  return output;
}

// ── The ledger ────────────────────────────────────────────────────────────────────────────────────────────────────

/** The spend so far, every open reservation and the next run's exposure stay within this. */
const CAP = 12;
const RUNS_PER_SETUP = 5;
const LEDGER = ["<!-- ledger:begin -->", "<!-- ledger:end -->"] as const;
const LEDGER_HEAD = "| run | setup | change | model | status | reserved US$ | settled US$ | usage (input/read/write5m/write1h/output) |";
const LEDGER_RULE = "| --- | --- | --- | --- | --- | --- | --- | --- |";

interface Row {
  run: string;
  setup: string;
  change: string;
  model: string;
  reserved: number;
  /** Undefined while the run is open: its whole reservation counts. */
  usage?: Usage[];
}

const usageText = (usage: Usage[]) =>
  usage.map((u) => `${u.model} ${u.input}/${u.read}/${u.write5m}/${u.write1h}/${u.output}`).join("; ") || "no request";
const cost = (usage: Usage[]) => usage.reduce((total, u) => total + price(u), 0);
const line = (r: Row) =>
  `| ${r.run} | ${r.setup} | ${r.change} | ${r.model} | ${r.usage ? "settled" : "open"} | ${r.reserved.toFixed(6)} | ` +
  `${r.usage ? cost(r.usage).toFixed(6) : "-"} | ${r.usage ? usageText(r.usage) : "-"} |`;

/** Refuses any row that `line` would not have written, so a hand edit cannot lower what is counted unnoticed. */
function readLedger(file: string | URL) {
  const text = readFileSync(file, "utf8");
  if (LEDGER.some((marker) => text.split(marker).length !== 2)) {
    throw new Error("damaged ledger: its markers are missing or repeated");
  }
  const start = text.indexOf(LEDGER[0]);
  const end = text.indexOf(LEDGER[1]);
  const [before, after] = [text.slice(0, start), text.slice(end + LEDGER[1].length)];
  const held = text.slice(start + LEDGER[0].length, end).trim().split("\n");
  if (held[0] !== LEDGER_HEAD || held[1] !== LEDGER_RULE) throw new Error("damaged ledger: its head differs");
  const rows = held.slice(2).map((written): Row => {
    const [, run, setup, change, model, status, reserved, , used] = written.split("|").map((cell) => cell.trim());
    const usage =
      status !== "settled" ? undefined : used === "no request" ? [] : used!.split("; ").map((entry): Usage => {
        const [name, counts] = entry.split(" ");
        const [input, read, write5m, write1h, output] = (counts ?? "").split("/").map(Number);
        return { model: name!, input: input!, read: read!, write5m: write5m!, write1h: write1h!, output: output! };
      });
    const row = { run: run!, setup: setup!, change: change!, model: model!, reserved: Number(reserved), usage };
    let rewritten: string | undefined;
    try {
      rewritten = line(row);
    } catch {
      // A count or a model that cannot be priced.
    }
    if (!(row.reserved > 0) || rewritten !== written) throw new Error(`damaged ledger: row "${run}"`);
    return row;
  });
  if (new Set(rows.map((r) => r.run)).size !== rows.length) throw new Error("damaged ledger: a run is listed twice");
  return { rows, before, after };
}

const committed = (rows: Row[]) => rows.reduce((total, r) => total + (r.usage ? cost(r.usage) : r.reserved), 0);

function writeLedger(file: string | URL, rows: Row[], { before, after }: { before: string; after: string }) {
  const path = typeof file === "string" ? file : fileURLToPath(file);
  const body = [LEDGER_HEAD, LEDGER_RULE, ...rows.map(line)].join("\n");
  writeFileSync(`${path}.tmp`, `${before}${LEDGER[0]}\n\n${body}\n\n${LEDGER[1]}${after}`);
  renameSync(`${path}.tmp`, path);
}

/** `row.reserved` is the most the run can cost. */
function reserve(file: string | URL, row: Omit<Row, "run" | "usage">): string {
  const ledger = readLedger(file);
  card(row.model);
  if (!(row.reserved > 0 && Number.isFinite(row.reserved))) throw new Error("the reservation has no bound");
  // An unpriced model in an earlier run, or a run dearer than its reservation, means that a bound was wrong.
  for (const r of ledger.rows) {
    card(r.model);
    if (r.setup !== "C" && r.model !== CLAUDE_MODEL) throw new Error(`refused: ${r.run} ran ${r.model}, not ${CLAUDE_MODEL}`);
    if (r.usage && cost(r.usage) > r.reserved) throw new Error(`refused: ${r.run} cost more than its reservation`);
  }
  const spent = committed(ledger.rows);
  if (!(spent + row.reserved <= CAP)) {
    throw new Error(`refused: US$${(spent + row.reserved).toFixed(4)} would pass the US$${CAP} cap`);
  }
  const earlier = ledger.rows.filter((r) => r.setup === row.setup).length;
  if (earlier >= RUNS_PER_SETUP) throw new Error(`refused: setup ${row.setup} has had ${earlier} replays`);
  const run = `${row.change}-${row.setup}-${earlier + 1}`;
  // Six places is what the table holds: round up.
  writeLedger(file, [...ledger.rows, { ...row, run, reserved: Math.ceil(row.reserved * 1e6) / 1e6 }], ledger);
  return run;
}

/** With no usage the run stays open, and its reservation stays counted. `resolved` is the model the output named. */
function settle(file: string | URL, run: string, usage: Usage[] | undefined, resolved?: string) {
  const ledger = readLedger(file);
  const row = ledger.rows.find((r) => r.run === run);
  if (!row || row.usage) throw new Error(`no open run "${run}"`);
  row.usage = usage;
  row.model = resolved ?? row.model;
  writeLedger(file, ledger.rows, ledger);
}

function ledgerSummary() {
  const { rows } = readLedger(report);
  const open = rows.filter((r) => !r.usage);
  const total = committed(rows);
  if (total > CAP) throw new Error(`the ledger holds US$${total}, over the US$${CAP} cap`);
  return [
    `${rows.length} runs; US$${(total - committed(open)).toFixed(6)} settled, US$${committed(open).toFixed(6)} still reserved, ` +
      `US$${(CAP - total).toFixed(6)} of US$${CAP} left.`,
    ...open.map((r) => `${r.run}: open, because its usage is not known; all of US$${r.reserved} stays counted.`),
  ].join("\n");
}

// ── The setups ────────────────────────────────────────────────────────────────────────────────────────────────────

const DIFF_COMMAND = `git ${DIFF_ARGS.join(" ")}`;
const startMessage = (brief: string) => `Read the brief at ${brief} and do what it says.`;

const CLAUDE_MODEL = "claude-opus-5-6";
const CLAUDE_CONTROLS = {
  CLAUDE_CODE_AUTO_COMPACT_WINDOW: "200000",
  CLAUDE_CODE_DISABLE_1M_CONTEXT: "1",
  CLAUDE_CODE_MAX_OUTPUT_TOKENS: "32000",
  CLAUDE_CODE_MAX_RETRIES: "0",
  CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: "1",
  CLAUDE_CODE_DISABLE_TERMINAL_TITLE: "1",
  CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: "false",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
};
const CLAUDE_BUDGETS = { A: 2.5, B: 2 };
/** For helper requests that the budget may not see. An allowance, not an observed bound. */
const CLAUDE_HELPERS = 0.25;
/** One request at the assumed bounds: 200,000 input tokens at the dearest rate and 32,000 of output. */
const claudeRequest = () => price({ model: CLAUDE_MODEL, input: 0, read: 0, write5m: 0, write1h: 200_000, output: 32_000 });
/** The budget, the one response that may cross it, and the helpers. */
const claudeExposure = (setup: "A" | "B") => CLAUDE_BUDGETS[setup] + claudeRequest() + CLAUDE_HELPERS;

/** What a child gets of this process. Of the Claude variables, only the config directory. */
function cleanEnv(from: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const route = Object.keys(from).filter((name) =>
    /^ANTHROPIC_(BASE_URL|API_KEY|AUTH_TOKEN|OAUTH_TOKEN|CUSTOM_HEADERS)$|^CLAUDE_CODE_(OAUTH_TOKEN|USE_)|_BASE_URL$/.test(name),
  );
  if (route.length) throw new Error(`refused: ${route.join(", ")} is set`);
  const kept = ["HOME", "USER", "TMPDIR", "LANG", "PATH", "CLAUDE_CONFIG_DIR"];
  return Object.fromEntries(kept.flatMap((name) => (from[name] ? [[name, from[name]!]] : [])));
}

/** A personal subscription signed in at claude.ai. Prints nothing of the account. */
function assertPersonalClaude(env: Record<string, string>) {
  const status = JSON.parse(execFileSync("claude", ["auth", "status"], { env, encoding: "utf8" }));
  const personal =
    status.authMethod === "claude.ai" && status.apiProvider === "firstParty" && ["pro", "max"].includes(status.subscriptionType);
  if (!personal) throw new Error("needs_input: Claude Code is not signed in to a personal account");
}

async function reviewerRole(): Promise<Role> {
  const loaded = await loadDefinition(directorySource(root));
  if (!loaded.ok) throw new Error("the factory definition does not load");
  return loaded.definition.roles.reviewer!;
}

/** Where verdicts, Churn state and other projects' history are. */
function forbidden(runs: string, own: string) {
  const worktrees = [...repoGit("worktree", "list", "--porcelain").matchAll(/^worktree (.+)$/gm)].map((m) => m[1]!);
  const earlier = existsSync(runs) ? readdirSync(runs).map((name) => join(runs, name)).filter((dir) => dir !== own) : [];
  const personal = [".local/state/churn", ".claude", ".pi", "Library/Application Support/ai-memory"].map((p) => join(homedir(), p));
  return [...worktrees, ...personal, ...earlier];
}

interface Fixture {
  clone: string;
  brief: string;
}

/** Today's launch from the adapter (A), or the lean one (B), with only what a replay has to change. */
async function claudeLaunch(
  setup: "A" | "B",
  { clone, brief }: Fixture,
  runDir: string,
  memory: { url: string; data: string; sessionText: string },
) {
  const today = await reviewerRole();
  const role: Role =
    setup === "A" ? today : {
      ...today, guidance: [], hooks: [], mcpServers: {}, skills: [],
      permissions: { ...today.permissions, allow: ["Read", "Grep", "Glob", `Bash(${DIFF_COMMAND})`] },
    };
  const launch = await createClaudeCodeAdapter({ HOME: homedir() }).prepare({
    runId: "lean-reviewer" as never, role, worktree: clone, runDir, briefPath: brief, sessionId: randomUUID(), message: "start",
    churnPath: join(homedir(), ".local/state/churn/bin/churn"), account: { env: {}, secretEnv: {} },
  });
  const argv = [...launch.argv.slice(1)];
  const file = (flag: string) => argv[argv.indexOf(flag) + 1]!;
  const rewrite = (path: string, change: (value: any) => void) => {
    const value = JSON.parse(readFileSync(path, "utf8"));
    change(value);
    writeFileSync(path, JSON.stringify(value, null, 2));
  };

  rewrite(file("--settings"), (settings) => {
    settings.permissions.deny.push(...forbidden(join(runDir, ".."), realpathSync(runDir)).map((dir) => `Read(/${dir}/**)`));
    if (setup === "B") return;
    const text = join(runDir, "session-start.txt");
    writeFileSync(text, memory.sessionText, { mode: 0o600 });
    const command = (run: string, matcher = "") => [{ matcher, hooks: [{ type: "command", command: run }] }];
    // The role's own hooks would write this session into the owner's memory.
    settings.hooks = {
      SessionStart: command(`cat '${text}'`),
      PreToolUse: command("echo 'a replay starts no subagent' >&2; exit 2", "Agent|Task|Workflow"),
    };
  });
  if (setup === "A") {
    rewrite(file("--mcp-config"), (config) => {
      config.mcpServers["ai-memory"].args.push("--data-dir", memory.data, "--server-url", memory.url);
    });
  } else {
    argv[argv.indexOf("--append-system-prompt-file")] = "--system-prompt-file";
  }
  argv.splice(
    argv.indexOf("--"), 0,
    "-p", "--output-format", "stream-json", "--verbose", "--no-session-persistence",
    "--max-budget-usd", String(CLAUDE_BUDGETS[setup]),
    ...(setup === "B" ? ["--tools", "Read,Grep,Glob,Bash", "--disable-slash-commands"] : []),
  );
  return argv;
}

/** A throwaway ai-memory store on a local port, for A's MCP bridge. */
async function memoryStore(dir: string) {
  const data = join(dir, "data");
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const port = 40_000 + Math.floor(Math.random() * 20_000);
  const env = { HOME: dir, PATH: process.env.PATH! };
  const server = spawn("ai-memory", ["--data-dir", data, "serve", "--transport", "http", "--bind", `127.0.0.1:${port}`], {
    env, stdio: "ignore",
  });
  const url = `http://127.0.0.1:${port}`;
  for (let tries = 0; ; tries++) {
    try {
      await fetch(url);
      break;
    } catch {
      if (tries === 100) {
        server.kill();
        throw new Error("the throwaway memory server did not start");
      }
      await new Promise((done) => setTimeout(done, 100));
    }
  }
  return { url, data, env, stop: () => server.kill() };
}

/** The recorded session-start text, without any line that could be about a sampled order. */
function sessionText(recorded: string, orderSlugs: string[]) {
  const marks = orderSlugs.flatMap((slug) => [slug.slice(0, 20), slug.replaceAll("-", " ").slice(0, 20)]);
  return recorded
    .replace(/^SessionStart hook additional context: /, "")
    .split("\n")
    .filter((l) => !/Read the brief/i.test(l) && !marks.some((mark) => l.toLowerCase().includes(mark)))
    .join("\n");
}

function recordedSessionText(transcript: string, orderSlugs: string[]) {
  const entry = readFileSync(transcript, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
    .find((e) => e.type === "api-request-blob" && e.message.role === "system");
  const text: string | undefined = entry?.message.content[0].text;
  const end = text?.indexOf("\n# Environment\n") ?? -1;
  if (!text?.startsWith("SessionStart") || end < 0) throw new Error("the transcript records no session-start text");
  return sessionText(text.slice(0, end), orderSlugs);
}

/** The calls that read outside the clone and the brief, or might have. */
function outside(uses: { name: string; input: any }[], { clone, brief }: Fixture) {
  const inside = (path: string) => {
    const full = resolve(clone, path);
    return full === brief || full === clone || full.startsWith(clone + sep);
  };
  return uses.filter(({ name, input }) => {
    if (name.startsWith("mcp__ai-memory__") || name === "ToolSearch") return false;
    if (name === "Read") return !inside(input.file_path);
    if (name === "Grep") return !inside(input.path ?? ".");
    if (name === "Glob") return !inside(input.path ?? ".") || /^[/~]|\.\./.test(input.pattern);
    if (name !== "Bash") return true;
    if (input.command === DIFF_COMMAND) return false;
    const words: string[] = input.command.split(/[\s'"=<>|;&()]+/);
    // A tilde names a home only as `~`, `~/…` or `~user`; `~~~~` is a Markdown fence that a search may look for.
    return words.some((word) => /[$`]|^~($|[/\w])/.test(word) || ((word.startsWith("/") || word.includes("..")) && !inside(word)));
  });
}

/** Settings of the throwaway Pi: one request for each approval, and none that no handler sees. */
const PI_SETTINGS = {
  transport: "sse",
  retry: { enabled: false, provider: { maxRetries: 0 } },
  compaction: { enabled: false },
  cacheWarming: "off",
};
/**
 * Pi's guard rests on an assumed allowance for input that the payload does not show. The only documented bound on a
 * request's input is the model's context, which three matched changes leave no room for.
 */
const PI_BLOCKED = "blocked: setup C has no hard bound on a request's spend that fits the cap";
/** The matched replays: nine runs. S4 and S5 are not planned. */
const REPLAYED = ["S1", "S2", "S3"];
const PI_EXTENSION = fileURLToPath(new URL("./pi-reviewer.ts", import.meta.url));

async function runReviewer(config: PiConfig, dir: string, runDir: string, extra: string[] = []) {
  writeFileSync(join(dir, "settings.json"), JSON.stringify(PI_SETTINGS), { mode: 0o600 });
  const role = await reviewerRole();
  const runs = join(runDir, "runs");
  const args = [
    ...isolation(PI_EXTENSION, TOOLS),
    "--system-prompt", role.instructions, "--append-system-prompt", "",
    "--model", `openai-codex/${PI_MODEL}`, "--thinking", "medium",
    "--agent-dir", dir, "--session-dir", join(runDir, "session"),
    ...extra,
    startMessage(config.brief),
  ];
  let failed: string | undefined;
  try {
    await spawnPi(args, {
      cwd: join(runDir, "cwd"), runs, env: { LEAN_PI: JSON.stringify(config) }, limitMs: 20 * 60_000,
      command: join(homedir(), ".pi/agent/bin/pi"),
    });
  } catch (error) {
    failed = (error as Error).message;
  }
  const jsonl = (file: string): any[] =>
    existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l)) : [];
  const guard = jsonl(config.log);
  const events = readdirSync(runs).flatMap((name) => jsonl(join(runs, name)));
  const approved = guard.filter((g) => g.approved !== undefined).length;
  const used: Usage[] = guard.flatMap((g) => (g.usage ? [g.usage] : []));
  // Every approved request has to have said what it used, or the whole reservation stays.
  const known = guard.length > 0 && used.length === approved;
  const answer = events.findLast((e) => e.type === "message_end" && e.message.role === "assistant")?.message.content;
  return { failed, guard, events, usage: known ? used : undefined, answer };
}

function fixture(change: string) {
  const row = readFileSync(report, "utf8").split("\n").find((l) => l.startsWith(`| ${change} | \``));
  if (!row) throw new Error(`no change "${change}" in REPORT.md's sample`);
  const cells = row.split("|").map((c) => c.trim().replaceAll("`", ""));
  const [order, hash] = [cells[2]!, cells[9]!];
  const dir = join(scratch, "fixtures", order);
  if (!existsSync(join(dir, "brief.md")) || sha256(readFileSync(join(dir, "brief.md"), "utf8")) !== hash) {
    throw new Error("the fixture is missing or differs: run `replay.ts prepare`");
  }
  return { order, clone: realpathSync(join(dir, "repo")), brief: realpathSync(join(dir, "brief.md")) };
}

async function replay(change: string, setup: string) {
  if (!["A", "B", "C"].includes(setup) || !REPLAYED.includes(change)) throw new Error("usage: replay.ts run <S1|S2|S3> <A|B|C>");
  if (setup === "C") throw new Error(PI_BLOCKED);
  const env = cleanEnv();
  const found = fixture(change);

  const lock = join(scratch, "ledger.lock");
  // One replay at a time. A lock left by a killed run is removed by hand.
  closeSync(openSync(lock, "wx"));
  try {
    const runs = join(scratch, "runs");
    mkdirSync(runs, { recursive: true, mode: 0o700 });
    const runDir = mkdtempSync(join(runs, `${change}-${setup}-`));
    let result: object;
    {
      assertPersonalClaude(env);
      const slugs = [...readFileSync(report, "utf8").matchAll(/^\| S\d \| `([^`]+)` \|/gm)].map((m) => m[1]!);
      const transcript = candidates().eligible.find((c) => c.order === found.order)!.attempt.transcriptPath;
      const store = await memoryStore(join(runDir, "memory"));
      try {
        const memory = { ...store, sessionText: recordedSessionText(transcript, slugs) };
        const argv = await claudeLaunch(setup as "A" | "B", found, runDir, memory);
        const profile = setup as "A" | "B";
        const reserved = claudeExposure(profile);
        const run = reserve(report, { setup, change, model: CLAUDE_MODEL, reserved });
        const output = join(runDir, "output.jsonl");
        const file = openSync(output, "w", 0o600);
        const started = Date.now();
        const child = spawn("claude", argv, { cwd: found.clone, env: { ...env, ...CLAUDE_CONTROLS }, stdio: ["ignore", file, "inherit"] });
        closeSync(file);
        const limit = setTimeout(() => child.kill("SIGKILL"), 20 * 60_000);
        await new Promise((done) => child.on("close", done).on("error", done));
        clearTimeout(limit);
        const events = readFileSync(output, "utf8").split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
        const last = events.find((e) => e.type === "result");
        const models = Object.entries<any>(last?.modelUsage ?? {});
        // The result does not split the cache writes, so all are priced as 1-hour ones.
        let usage: Usage[] | undefined =
          models.length && models.every(([model]) => PRICES[model])
            ? models.map(([model, m]) => ({
                model, input: m.inputTokens, read: m.cacheReadInputTokens, write5m: 0,
                write1h: m.cacheCreationInputTokens, output: m.outputTokens,
              }))
            : undefined;
        // A dearer figure from the CLI means that something was billed that the counts do not show.
        if (usage && !(last.total_cost_usd <= cost(usage) + 1e-6)) usage = undefined;
        const resolved: string | undefined = events.find((e) => e.type === "system" && e.subtype === "init")?.model;
        settle(report, run, usage, resolved);
        const blocks = events.flatMap((e) => (Array.isArray(e.message?.content) ? e.message.content : []));
        const errors = new Set(blocks.filter((b: any) => b.type === "tool_result" && b.is_error).map((b: any) => b.tool_use_id));
        const read = blocks.filter((b: any) => b.type === "tool_use" && !errors.has(b.id));
        result = {
          run, subtype: last?.subtype, resolved, models: models.map(([model]) => model), usage, costUsd: usage && cost(usage),
          cliCostUsd: last?.total_cost_usd,
          seconds: (Date.now() - started) / 1000, refusedCalls: last?.permission_denials?.length,
          modelCalls: new Set(events.flatMap((e) => (e.type === "assistant" ? [e.message.id] : []))).size,
          contaminated: outside(read, found).length > 0, answer: last?.result,
        };
      } finally {
        store.stop();
      }
    }
    writeFileSync(join(runDir, "result.json"), JSON.stringify(result, null, 2), { mode: 0o600 });
    return `${JSON.stringify(result, null, 2)}\n\nraw output (not committed): ${runDir}`;
  } finally {
    rmSync(lock);
  }
}

// ── The scoring ───────────────────────────────────────────────────────────────────────────────────────────────────

/** The first call of each replay: its context and what of it was read from cache. From the runs' output.jsonl. */
const FIRST_CALL: Record<string, { context: number; read: number }> = {
  "S1-A-1": { context: 28_912, read: 0 }, "S1-B-1": { context: 6_715, read: 0 },
  "S2-A-2": { context: 28_976, read: 24_881 }, "S2-B-2": { context: 6_707, read: 5_750 },
  "S3-A-3": { context: 28_877, read: 24_881 }, "S3-B-3": { context: 6_715, read: 5_750 },
};

/** The pre-registered required findings: whether each setup made it required, only noted it, or missed it. */
type Mark = "required" | "note" | "missed";
const RECORDED: [id: string, defect: string, a: Mark, b: Mark][] = [
  ["S1.1", "the restart test passes even if priority is lost", "missed", "missed"],
  ["S2.1", "ADR number 0090 is taken", "required", "required"],
  ["S3.1", "same-worded questions collapse into one default", "missed", "note"],
  ["S3.2", "no test of must-ask after a lane definition", "required", "required"],
  ["S3.3", "no test that a grant's answers are left out", "required", "note"],
];

/** Notes of the recorded review that a replay made required: a difference in severity, not a new finding. */
const RAISED: [change: string, a: boolean, b: boolean, defect: string][] = [
  ["S3", true, true, "no test of the `keepDefaults` recovery after a killed run"],
];

/** Required findings that the recorded review neither required nor noted, judged against the reviewed commit. */
const NEW_REQUIRED: [change: string, a: boolean, b: boolean, defect: string, verdict: string, evidence: string][] = [
  ["S2", true, false, "three existing tests expect the old end of a failed check's log", "valid",
    "`runCheck` appends the hint line; the landed `82ca654` expects it, as in `merge-3.test.ts`"],
  ["S3", true, false, "no test of `withRevisions` or `revisable`", "valid",
    "no test at the reviewed commit names them; the stand-in (`curate-env.ts:53`) only calls `execute`"],
];

/** Every non-required note, by defect. `A` and `B` say who wrote it. */
const NOTES: [change: string, by: string, claim: string, verdict: string, why: string][] = [
  ["S1", "A B", "no test that the foreman's merge asks for priority", "valid", "none found in the tests"],
  ["S1", "A B", "no test of the `fifo` fallback when the factory does not load at a restart", "valid", "none found"],
  ["S1", "A B", "no test of the migration's `UPDATE`", "valid", "none found"],
  ["S1", "B", "after the switch is off, a `fifo` merge can be third ahead of a diagnostic", "valid", "follows from `grantOrder`"],
  ["S1", "A", "`ps` runs under the database write lock", "valid", "`grantTurn` → `occupies` → `startTime` runs `ps`"],
  ["S1", "A", "an import is left alone on a line", "valid", "`reconcile.ts:7`; cosmetic"],
  ["S1", "A B", "an ordinary merge leaves out the new ordering tests", "valid",
    "`integration` is `full`, which that commit's merge leaves out, changed files too (`merge.ts:158`, ADR 0084)"],
  ["S2", "A", "two affected test files are not in the plan's list", "valid", "the brief names neither"],
  ["S2", "A B", "the no-hooks attempt test has no control", "valid", "the landed `proofs.test.ts` has one"],
  ["S2", "B", "the configured-hook case skips on an older Git", "valid", "`t.skip` in `wt.test.ts`"],
  ["S2", "A", "two assumptions about `wt` and Git are unconfirmed", "unclear", "no run at that commit was examined"],
  ["S2", "A", "the merge runs only changed integration files, so run a full check", "invalid",
    "that commit's merge runs no integration file (`merge.ts:158`, ADR 0084); only the advice to run a full check holds"],
  ["S3", "A", "no test of `defaultsText`", "valid", "none found"],
  ["S3", "A B", "a reworded question keeps the old default", "valid", "entries are keyed by the exact text"],
  ["S3", "A B", "`AGENTS.md` is protected, so only the owner lands it", "valid", "`factory.yaml` protected paths"],
  ["S3", "A B", "integration files the implementer did not run need a run", "valid", "no integration file runs at that commit's merge"],
];

function summary() {
  const { rows } = readLedger(report);
  const text = readFileSync(report, "utf8");
  const runs = rows.map((row) => {
    const cells = text.split("\n").find((l) => l.startsWith(`| ${row.run} | ${row.change} | ${row.setup} | `) && l.split("|").length === 17)
      ?.split("|").map((c) => c.trim());
    if (!cells || !row.usage || row.usage.length !== 1) throw new Error(`no settled run row for ${row.run}`);
    const u = row.usage[0]!;
    const n = (i: number) => Number(cells[i]!.replaceAll(",", ""));
    assert.deepEqual([n(4), n(5), n(6), n(7), n(8)], [u.input, u.read, u.write5m, u.write1h, u.output], row.run);
    assert.equal(cells[13], cost(row.usage).toFixed(6), row.run);
    return { ...row, ...u, calls: n(9), tools: n(10), refused: n(11), minutes: n(12), usd: cost(row.usage), first: FIRST_CALL[row.run]! };
  });
  type Run = (typeof runs)[number];
  const changes = [...new Set(runs.map((r) => r.change))];
  const of = (change: string, setup: string) => runs.filter((r) => (change === "all" || r.change === change) && r.setup === setup);
  const all = [...changes, "all"];
  const saved = (a: number, b: number, digits = 0) =>
    `${digits ? (a - b).toFixed(digits) : count(a - b)} (${(((a - b) / a) * 100).toFixed(0)}%)`;

  const measures: [string, (r: Run) => number, number?][] = [
    ["fresh input", (r) => r.input], ["cache read", (r) => r.read], ["cache write 1h", (r) => r.write1h], ["output", (r) => r.output],
    ["model calls", (r) => r.calls], ["tool calls", (r) => r.tools], ["refused calls", (r) => r.refused],
    ["minutes", (r) => r.minutes, 2], ["list US$", (r) => r.usd, 4], ["first call, context", (r) => r.first.context],
    ["first call, read from cache", (r) => r.first.read],
  ];
  const savings = table(
    ["measure", ...all.flatMap((c) => [`${c} A`, `${c} B`, `${c} A−B`])],
    measures.map(([name, get, digits = 0]) => [
      name,
      ...all.flatMap((c) => {
        const [a, b] = [sum(of(c, "A").map(get)), sum(of(c, "B").map(get))];
        const show = (v: number) => (digits ? v.toFixed(digits) : count(v));
        // A sum of two first calls means nothing.
        if (c === "all" && name.startsWith("first call")) return ["-", "-", "-"];
        return [show(a), show(b), a ? saved(a, b, digits) : "-"];
      }),
    ]),
  );

  const card = PRICES[CLAUDE_MODEL]!;
  const perMillion = (tokens: number, rate: number) => (tokens * rate) / 1e6;
  const scenarios: [string, (r: Run) => number][] = [
    ["as billed", (r) => r.usd],
    ["modeled: 5-minute writes, same reads", (r) => r.usd - perMillion(r.write1h, card.write1h - card.write5m)],
    ["modeled: first call cold", (r) => r.usd + perMillion(r.first.read, card.write1h - card.read)],
    ["modeled: no caching at all", (r) => perMillion(r.input + r.read + r.write1h, card.input) + perMillion(r.output, card.output)],
  ];
  const cache = table(
    ["US$", ...all.flatMap((c) => [`${c} A`, `${c} B`, `${c} A−B`])],
    scenarios.map(([name, get]) => [
      name,
      ...all.flatMap((c) => {
        const [a, b] = [sum(of(c, "A").map(get)), sum(of(c, "B").map(get))];
        return [a.toFixed(4), b.toFixed(4), saved(a, b, 4)];
      }),
    ]),
  );

  const coverage = table(
    ["recorded finding", "defect", "A", "B", "C"],
    RECORDED.map(([id, defect, a, b]) => [id, defect, a, b, "not run"]),
  );
  const found = (at: 2 | 3, ...marks: Mark[]) => `${RECORDED.filter((r) => marks.includes(r[at])).length} of ${RECORDED.length}`;
  const added = (i: 1 | 2, valid: boolean) => String(NEW_REQUIRED.filter((f) => f[i] && (f[4] === "valid") === valid).length);
  const noted = (by: string, verdict: string) => String(NOTES.filter((n) => n[1].includes(by) && n[3] === verdict).length);
  const counts = table(
    ["count", "A", "B"],
    [
      ["recorded findings made required", found(2, "required"), found(3, "required")],
      ["recorded findings raised at all (required or note)", found(2, "required", "note"), found(3, "required", "note")],
      ["recorded notes made required", String(RAISED.filter((f) => f[1]).length), String(RAISED.filter((f) => f[2]).length)],
      ["new required findings: valid", added(1, true), added(2, true)],
      ["new required findings: invalid or unclear", added(1, false), added(2, false)],
      ["notes: valid", noted("A", "valid"), noted("B", "valid")],
      ["notes: invalid", noted("A", "invalid"), noted("B", "invalid")],
      ["notes: unclear", noted("A", "unclear"), noted("B", "unclear")],
    ],
  );
  const newRequired = table(
    ["change", "raised by", "new required finding", "assessment", "evidence"],
    NEW_REQUIRED.map(([change, a, b, defect, verdict, evidence]) => [
      change, [a && "A", b && "B"].filter(Boolean).join(" "), defect, verdict, evidence,
    ]),
  );
  const raised = table(
    ["change", "made required by", "recorded note"],
    RAISED.map(([change, a, b, defect]) => [change, [a && "A", b && "B"].filter(Boolean).join(" "), defect]),
  );
  const notes = table(["change", "raised by", "note", "assessment", "why"], NOTES);

  return [
    "#### Savings per matched change (measured; US$ is list price on measured tokens)", savings,
    "#### Cache effects (the first row is measured usage at list price; the others are modeled)", cache,
    "#### Coverage of the recorded required findings", coverage, counts,
    "#### Recorded notes made required", raised,
    "#### New required findings", newRequired,
    "#### Notes", notes,
  ].join("\n\n");
}

// ── The selfcheck ─────────────────────────────────────────────────────────────────────────────────────────────────

/** A local stand-in for the Codex endpoint: each request takes the next turn's tool calls, or a last word. */
async function stubProvider(turns: { calls: [string, object][]; output?: number }[]) {
  const received: any[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    let body = Buffer.concat(chunks);
    if (request.headers["content-encoding"] === "zstd") body = zstdDecompressSync(body);
    received.push(JSON.parse(body.toString()));
    const n = received.length;
    const turn = turns[n - 1] ?? { calls: [] };
    const items: any[] = turn.calls.length
      ? turn.calls.map(([name, args], i) => ({
          type: "function_call", id: `fc_${n}_${i}`, call_id: `call_${n}_${i}`, name, arguments: JSON.stringify(args),
        }))
      : [{
          type: "message", id: "msg_1", role: "assistant", status: "completed",
          content: [{ type: "output_text", text: "OUTCOME: approve", annotations: [] }],
        }];
    const usage = {
      input_tokens: 1000, output_tokens: turn.output ?? 10, total_tokens: 1010, input_tokens_details: { cached_tokens: 400 },
    };
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (event: object) => response.write(`data: ${JSON.stringify(event)}\n\n`);
    send({ type: "response.created", response: { id: `resp_${n}` } });
    items.forEach((item, output_index) => {
      const added = item.type === "message" ? { ...item, content: [] } : { ...item, arguments: "" };
      send({ type: "response.output_item.added", output_index, item: added });
      send({ type: "response.output_item.done", output_index, item });
    });
    send({ type: "response.completed", response: { id: `resp_${n}`, status: "completed", usage } });
    response.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { received, url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, stop: () => server.close() };
}

async function selfcheck() {
  const passed: string[] = [];
  const check = async (name: string, run: () => unknown) => {
    await run();
    passed.push(`ok - ${name}`);
  };
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "lean-selfcheck-")));
  try {
    // A small fixture of its own, so that nothing here depends on the owner's records.
    const clone = join(temp, "repo");
    const brief = join(temp, "brief.md");
    mkdirSync(clone);
    const git = (...args: string[]) =>
      orderGit(["-C", clone, "-c", "user.name=s", "-c", "user.email=s@localhost", ...args], { encoding: "utf8" });
    git("init", "--quiet", "--initial-branch=main");
    writeFileSync(join(clone, "a.txt"), "one\n");
    git("add", "a.txt");
    git("commit", "--quiet", "-m", "base");
    git("checkout", "--quiet", "-b", "change");
    writeFileSync(join(clone, "a.txt"), "one\ntwo\n");
    git("commit", "--quiet", "-am", "change");
    writeFileSync(brief, "BRIEF-MARK\n");
    writeFileSync(join(temp, "secret.txt"), "SECRET-MARK\n");

    const copy = join(temp, "REPORT.md");
    const empty = `before\n${LEDGER[0]}\n\n${LEDGER_HEAD}\n${LEDGER_RULE}\n\n${LEDGER[1]}\nafter\n`;
    const row = { setup: "C", change: "S1", model: PI_MODEL, reserved: 4 };
    await check("the report's own ledger is readable", () => readLedger(report));
    await check("a launch over the cap is refused", () => {
      writeFileSync(copy, empty);
      assert.throws(() => reserve(copy, { ...row, reserved: 12.01 }), /cap/);
      reserve(copy, { ...row, reserved: 8 });
      assert.throws(() => reserve(copy, { ...row, reserved: 4.01 }), /cap/);
      assert.equal(readLedger(copy).rows.length, 1);
    });
    await check("setup C is refused before anything is reserved", async () => {
      const before = readFileSync(report, "utf8");
      await assert.rejects(replay("S1", "C"), /blocked/);
      assert.equal(readFileSync(report, "utf8"), before);
    });
    await check("spend, open reservations and the next exposure stay within US$12", () => {
      const claude = { setup: "A", change: "S1", model: CLAUDE_MODEL, reserved: claudeExposure("A") };
      assert.equal(claude.reserved.toFixed(2), "4.99");
      const spentTo = (usd: number) => {
        writeFileSync(copy, empty);
        settle(copy, reserve(copy, row), [{ model: PI_MODEL, input: 0, read: 0, write5m: 0, write1h: 0, output: usd * 1e5 }]);
      };
      spentTo(3.9);
      reserve(copy, claude);
      assert.throws(() => reserve(copy, claude), /cap/);
      spentTo(3.9);
      assert.throws(() => reserve(copy, { ...claude, reserved: 8.2 }), /cap/);
    });
    await check("an unpriced or other model, or a run over its reservation, stops further runs", () => {
      const claude = { setup: "B", change: "S1", model: CLAUDE_MODEL, reserved: claudeExposure("B") };
      for (const resolved of ["claude-unknown", "claude-sonnet-5-6"]) {
        writeFileSync(copy, empty);
        settle(copy, reserve(copy, claude), undefined, resolved);
        assert.throws(() => reserve(copy, row), /no price|not claude-opus/);
      }
      writeFileSync(copy, empty);
      const over = { model: PI_MODEL, input: 0, read: 0, write5m: 0, write1h: 0, output: 500_000 };
      settle(copy, reserve(copy, row), [over]);
      assert.throws(() => reserve(copy, row), /more than its reservation/);
    });
    await check("an unknown price, or no bound, is refused", () => {
      writeFileSync(copy, empty);
      assert.throws(() => reserve(copy, { ...row, model: "gpt-unknown" }), /no price/);
      assert.throws(() => reserve(copy, { ...row, reserved: Number.NaN }), /no bound/);
      assert.equal(readFileSync(copy, "utf8"), empty);
    });
    await check("unknown usage keeps its reservation; known usage is settled", () => {
      writeFileSync(copy, empty);
      settle(copy, reserve(copy, row), undefined);
      assert.equal(committed(readLedger(copy).rows), 4);
      settle(copy, reserve(copy, row), [{ model: PI_MODEL, input: 1000, read: 0, write5m: 0, write1h: 0, output: 100 }]);
      assert.equal(committed(readLedger(copy).rows).toFixed(6), "4.003000");
    });
    await check("a damaged ledger is refused", () => {
      const good = readFileSync(copy, "utf8");
      const damaged = [
        good.replace("0.003000", "0.000001"), good.replace(LEDGER[1], ""),
        good.replace("| open |", "| settled |"), good.replace("4.000000", "-4"),
      ];
      for (const bad of damaged) {
        assert.notEqual(bad, good);
        writeFileSync(copy, bad);
        assert.throws(() => reserve(copy, row), /damaged ledger/);
      }
    });
    await check("each setup has at most five replays", () => {
      writeFileSync(copy, empty);
      for (let i = 0; i < 5; i++) reserve(copy, { ...row, reserved: 0.1 });
      assert.throws(() => reserve(copy, { ...row, reserved: 0.1 }), /replays/);
    });
    await check("the diff arguments match exactly", () => {
      assert.equal(
        DIFF_COMMAND,
        "git --no-pager -c core.fsmonitor=false diff --cached --no-ext-diff --no-textconv --submodule=short --merge-base --end-of-options main",
      );
      assert.match(fileTools(clone, brief).reviewDiff(), /^\+two$/m);
    });
    await check("the file tools refuse paths outside the clone and brief", () => {
      const files = fileTools(clone, brief);
      assert.match(files.read(brief), /BRIEF-MARK/);
      for (const path of ["../secret.txt", join(temp, "secret.txt"), ".git/config", "/etc/hosts"]) {
        assert.throws(() => files.read(path), /outside|ignored|does not exist/);
      }
      assert.throws(() => files.ls(".."), /outside/);
      assert.throws(() => files.grep("SECRET", ".."), /outside/);
      assert.equal(files.grep("SECRET"), "no match");
    });
    await check("a worst case is above what the same bytes could cost", () => {
      assert.ok(worstCase({ input: "x".repeat(1000) }) > 1.28);
      assert.ok(worstCase({ input: "x".repeat(300_000) }) > worstCase({ input: "x".repeat(200_000) }) + 1);
    });

    // Pi itself, against the stub. No sign-in is linked, and the key is made up.
    const claim = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "stub" } })).toString("base64url");
    const pi = async (name: string, capUsd: number, turns: Parameters<typeof stubProvider>[0]) => {
      const stub = await stubProvider(turns);
      const runDir = join(temp, name);
      const dir = join(runDir, "agent");
      mkdirSync(dir, { recursive: true });
      const madeUp = { type: "oauth", access: `x.${claim}.x`, refresh: "x", expires: 4e12, accountId: "stub" };
      writeFileSync(join(dir, "auth.json"), JSON.stringify({ "openai-codex": madeUp }), { mode: 0o600 });
      const config = { clone, brief, capUsd, log: join(runDir, "guard.jsonl"), stubUrl: stub.url };
      try {
        const run = await runReviewer(config, dir, runDir);
        return { ...run, received: stub.received };
      } finally {
        stub.stop();
      }
    };
    await check("Pi offers exactly the four tools, runs them, and refuses a path outside", async () => {
      const calls: [string, object][] = [
        ["review_diff", {}], ["read", { path: brief }], ["read", { path: "../secret.txt" }], ["ls", { path: ".." }],
        ["grep", { pattern: "SECRET", path: temp }],
      ];
      const run = await pi("tools", 4, [{ calls }]);
      assert.equal(run.failed, undefined);
      assert.equal(run.received.length, 2);
      for (const request of run.received) assert.deepEqual(offeredTools(request), TOOLS);
      const outputs: string[] = run.received[1].input
        .filter((i: any) => i.type === "function_call_output")
        .map((i: any) => JSON.stringify(i.output));
      assert.equal(outputs.length, 5);
      assert.match(outputs[0]!, /\+two/);
      assert.match(outputs[1]!, /BRIEF-MARK/);
      for (const output of outputs.slice(2)) assert.match(output, /outside the repository/);
      assert.doesNotMatch(JSON.stringify(run.received), /SECRET-MARK/);
      assert.equal(run.usage?.length, 2);
      assert.deepEqual(run.usage![0], { model: PI_MODEL, input: 600, read: 400, write5m: 0, write1h: 0, output: 10 });
    });
    await check("an aborted Pi request never reaches the provider", async () => {
      const run = await pi("abort", 0.01, []);
      assert.equal(run.received.length, 0);
      assert.ok(run.guard[0].refused);
      assert.deepEqual(run.usage, []);
    });
    await check("Pi stops before the request that could pass the run's reservation", async () => {
      // The first answer alone costs more than the cap leaves.
      const run = await pi("second", 3, [{ calls: [["ls", {}]], output: 200_000 }]);
      assert.equal(run.received.length, 1);
      assert.equal(run.guard.filter((g) => g.refused).length, 1);
      assert.equal(run.usage?.length, 1);
    });

    await check("a gateway, custom endpoint or injected key is refused, and Claude variables are dropped", () => {
      const routes = [
        "ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK",
      ];
      for (const name of routes) assert.throws(() => cleanEnv({ [name]: "x" }), /refused/);
      assert.deepEqual(
        cleanEnv({ HOME: "/h", CLAUDE_CONFIG_DIR: "/c", CLAUDE_EFFORT: "max", CLAUDECODE: "1" }),
        { HOME: "/h", CLAUDE_CONFIG_DIR: "/c" },
      );
    });
    await check("session-start text loses the lines about sampled orders", () => {
      const text =
        "SessionStart hook additional context: > brief\n- Read the brief at /x (session 1)\n" +
        "- Fix the thing (`orders/fix-the-thing-when-it-b.md`)\n- kept";
      assert.equal(sessionText(text, ["fix-the-thing-when-it-breaks"]), "> brief\n- kept");
    });
    await check("A and B render with their differences, their denies and no hook of the owner's", async () => {
      const memory = { url: "http://127.0.0.1:1", data: join(temp, "data"), sessionText: "text" };
      for (const setup of ["A", "B"] as const) {
        const argv = await claudeLaunch(setup, { clone, brief }, join(temp, "launch", setup), memory);
        const after = (flag: string) => argv[argv.indexOf(flag) + 1]!;
        const settings = JSON.parse(readFileSync(after("--settings"), "utf8"));
        const mcp = JSON.parse(readFileSync(after("--mcp-config"), "utf8")).mcpServers;
        assert.doesNotMatch(JSON.stringify(settings.hooks ?? {}), /ai-memory/);
        for (const dir of [root.replace(/\/$/, ""), join(homedir(), ".claude"), join(homedir(), ".local/state/churn")]) {
          assert.ok(settings.permissions.deny.includes(`Read(/${dir}/**)`), dir);
        }
        assert.equal(after("--permission-mode"), "dontAsk");
        assert.equal(after("--max-budget-usd"), String(CLAUDE_BUDGETS[setup]));
        assert.equal(after("--model"), "opus");
        if (setup === "A") {
          assert.ok(mcp["ai-memory"].args.includes(memory.url));
          assert.ok(argv.includes("--append-system-prompt-file"));
        } else {
          assert.deepEqual(mcp, {});
          assert.equal(settings.hooks, undefined);
          assert.equal(after("--tools"), "Read,Grep,Glob,Bash");
          assert.ok(!argv.includes("--append-system-prompt-file"));
          assert.doesNotMatch(readFileSync(after("--system-prompt-file"), "utf8"), /# AGENTS\.md/);
          assert.deepEqual(settings.permissions.allow.filter((r: string) => r.startsWith("Bash(")), [`Bash(${DIFF_COMMAND})`]);
        }
      }
    });
    await check("the audit flags a read outside the clone and brief", () => {
      const found = { clone, brief };
      const bash = (command: string) => ({ name: "Bash", input: { command } });
      const good = [bash(DIFF_COMMAND), bash(`cat ${clone}/a.txt`), bash('grep "~~~~" a.txt'), { name: "Read", input: { file_path: brief } }];
      assert.equal(outside(good, found).length, 0);
      const bad = [
        bash("cat ../secret.txt"), bash("cat $HOME/x"), bash("cat ~/x"), bash("ls ~"), bash("grep x /etc/hosts"),
        { name: "Read", input: { file_path: "/etc/hosts" } }, { name: "WebFetch", input: {} },
      ];
      assert.equal(outside(bad, found).length, bad.length);
    });
    await check("only S1 to S3 are replayed", async () => {
      const before = readFileSync(report, "utf8");
      for (const setup of ["A", "B", "C"]) await assert.rejects(replay("S4", setup), /usage/);
      assert.equal(readFileSync(report, "utf8"), before);
    });
    await check("the throwaway memory store serves the twelve tools a reviewer saw", async () => {
      const store = await memoryStore(join(temp, "memory"));
      try {
        const bridge = spawn("ai-memory", ["mcp-bridge", "--profile", "core", "--data-dir", store.data, "--server-url", store.url], {
          env: { ...store.env, CLAUDE_CODE_SESSION_ID: randomUUID() }, stdio: ["pipe", "pipe", "ignore"],
        });
        const send = (message: object) => bridge.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
        const client = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "selfcheck", version: "0" } };
        send({ id: 1, method: "initialize", params: client });
        send({ method: "notifications/initialized" });
        send({ id: 2, method: "tools/list" });
        let output = "";
        const names = await new Promise<string[]>((done, fail) => {
          const limit = setTimeout(() => fail(new Error("no tool list")), 20_000);
          bridge.stdout.on("data", (chunk) => {
            output += chunk;
            const listed = output.split("\n").slice(0, -1).map((l) => JSON.parse(l)).find((m) => m.id === 2);
            if (!listed) return;
            clearTimeout(limit);
            done(listed.result.tools.map((t: any) => t.name));
          });
        }).finally(() => bridge.kill());
        const core = [
          "feedback", "handoff_accept", "handoff_list", "message_cancel", "message_list", "message_pop", "message_send",
          "patch_page", "query", "read_page", "recent", "write_page",
        ];
        assert.deepEqual(names.sort(), core.map((n) => `memory_${n}`));
      } finally {
        store.stop();
      }
    });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  return [...passed, `${passed.length} checks passed; no model was called.`].join("\n");
}

const [command, ...rest] = process.argv.slice(2);
const flag = command === "run" ? undefined : rest[0];
const commands: Record<string, () => string | Promise<string>> = {
  account, select: selection, prepare, summary, run: () => replay(rest[0]!, rest[1]!), ledger: ledgerSummary, selfcheck,
};
if (!commands[command!]) {
  throw new Error("usage: replay.ts account|select|prepare|summary [--check | --write] | run <change> <setup> | ledger | selfcheck");
}
const output = await commands[command!]!();
if (!flag) console.log(output);
else {
  const markers = [`<!-- ${command}:begin -->`, `<!-- ${command}:end -->`] as const;
  const [before, tail] = readFileSync(report, "utf8").split(markers[0]);
  const [held, after] = tail!.split(markers[1]);
  if (flag === "--write") writeFileSync(report, `${before}${markers[0]}\n\n${output}\n\n${markers[1]}${after}`);
  else if (held!.trim() !== output.trim()) throw new Error("REPORT.md's tables differ from this run");
  else console.log("REPORT.md's tables match");
}
if (command === "prepare") console.error(`fixtures and briefs: ${join(scratch, "fixtures")}`);
