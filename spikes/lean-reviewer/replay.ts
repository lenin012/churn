// `account`: where the tokens of three recent build reviews went. `select`: which landed changes to replay. `prepare`:
// their fixture repositories and briefs, in private scratch. Reads a reviewer attempt's brief.md, attempt.json and the
// transcript that attempt.json names, and only lists directories otherwise. Prints no message text.
// `preflight`: every check of a setup C run but the model request. `run <S1..S3> C <1|2>`: one review by Pi, on the
// personal subscription, only on a verified route. `ledger` and `summary`: the historical A and B runs and the scores.
// `selfcheck`: proves setup C's guard against a local stub, with no network.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync,
  realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { zstdDecompressSync } from "node:zlib";
import { readDirection } from "../../packages/agents/src/direction.ts";
import { orderGit } from "../../packages/cli/src/order-git.ts";
import { agentDir, isolation, piEnvironment, spawnPi } from "../../packages/cli/src/pi.ts";
import { changeId } from "../../packages/cli/src/review.ts";
import { directorySource, loadDefinition } from "../../packages/definition/src/index.ts";
import {
  contradiction, fileTools, offeredTools, OWNER_ATTESTATION, PI_BASE_URL, PI_MODEL, PI_PROVIDER, PRICES, price,
  routeProblem, sentPrompt, TOOLS, wireGate,
  type PiConfig, type RouteFacts, type Usage,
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

// ── The ledger of A and B ─────────────────────────────────────────────────────────────────────────────────────────
// Historical: nothing writes it any more, and setup C neither reads nor reserves in it.

const CAP = 12;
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

// ── Setup C ───────────────────────────────────────────────────────────────────────────────────────────────────────

const startMessage = (brief: string) => `Read the brief at ${brief} and do what it says.`;

/** The model of A and B, which `summary` prices them at. */
const CLAUDE_MODEL = "claude-opus-5-6";

/** Settings of the throwaway Pi: one request for each approval, and none that no handler sees. */
const PI_SETTINGS = {
  transport: "sse",
  retry: { enabled: false, provider: { maxRetries: 0 } },
  compaction: { enabled: false },
  cacheWarming: "off",
};
/** The matched replays. S4 and S5 are not planned. */
const REPLAYED = ["S1", "S2", "S3"];
const PI_EXTENSION = fileURLToPath(new URL("./pi-reviewer.ts", import.meta.url));
/** Only ends a run that is stuck. */
const LIMIT_MS = 30 * 60_000;

interface Expected {
  clone: string;
  brief: string;
  /** Prefixes of the reviewed commit and of `main`, and the 12 characters of the change identity. */
  head: string;
  start: string;
  identity: string;
  hash: string;
}

/** What a run is made of. `selfcheck` makes its own, with a fake home, a local stub and no network. */
interface World {
  scratch: string;
  home: string;
  /** The command that starts Pi, and any arguments before Pi's own. */
  launch: string[];
  limitMs: number;
  expected: (change: string) => Expected;
  stub?: PiConfig["stub"];
  model?: string;
  extra?: string[];
  /** Adds to Pi's directory before it is used. */
  addTo?: (agentDir: string) => void;
}

/** The fixture that REPORT.md's sample records for a change. */
function reported(change: string): Expected {
  const row = readFileSync(report, "utf8").split("\n").filter((l) => l.startsWith(`| ${change} | \``));
  if (row.length !== 1) throw new Error(`no one row for "${change}" in REPORT.md's sample`);
  const cells = row[0]!.split("|").map((c) => c.trim().replaceAll("`", ""));
  const dir = join(scratch, "fixtures", cells[2]!);
  return {
    clone: join(dir, "repo"), brief: join(dir, "brief.md"),
    start: cells[4]!, head: cells[5]!, identity: cells[7]!.replace("match ", ""), hash: cells[9]!,
  };
}

const liveWorld = (): World => ({
  scratch, home: homedir(), launch: [join(homedir(), ".pi/agent/bin/pi")], limitMs: LIMIT_MS, expected: reported,
});

const within = (folder: string, path: string) => path === folder || path.startsWith(folder + sep);

/** Throws unless the fixture and its brief are the recorded ones and nothing was added to them. */
function verifyFixture(e: Expected) {
  const differs = (what: string): never => {
    throw new Error(`the fixture differs from the record: ${what}`);
  };
  if (!existsSync(e.brief) || !lstatSync(e.brief).isFile()) differs("no brief");
  if (sha256(readFileSync(e.brief, "utf8")) !== e.hash) differs("the brief");
  if (!existsSync(join(e.clone, ".git"))) differs("no repository");
  const git = (...args: string[]) => orderGit(["-C", e.clone, ...args], { encoding: "utf8", maxBuffer: Infinity }).trim();
  const head = git("rev-parse", "HEAD");
  if (!head.startsWith(e.head)) differs("HEAD");
  if (!git("rev-parse", "main").startsWith(e.start)) differs("main");
  const identity = changeId(e.clone, "main").slice(6, 18);
  if (identity !== e.identity) differs("the change identity");
  if (git("status", "--porcelain", "--untracked-files=all", "--ignored")) differs("the tree is not clean");
  if (existsSync(join(e.clone, "spikes/lean-reviewer"))) differs("it holds this spike");
  return { head, identity, briefSha256: e.hash };
}

/** The personal sign-in's path. Its content is never read here, and a work installation's is refused. */
function signInFile(home: string): string {
  const agent = join(home, ".pi/agent");
  const work = join(home, ".pi/agent-work");
  const file = join(agent, "auth.json");
  if (!existsSync(file) || !statSync(file).isFile()) throw new Error("no personal sign-in: ~/.pi/agent/auth.json");
  const real = realpathSync(file);
  if (existsSync(work)) {
    const shared = existsSync(join(work, "auth.json")) && statSync(join(work, "auth.json")).ino === statSync(file).ino;
    if (shared || realpathSync(agent) === realpathSync(work) || within(realpathSync(work), real)) {
      throw new Error("the personal sign-in is linked to the work installation");
    }
  }
  if (!within(realpathSync(agent), real)) throw new Error("the personal sign-in leads outside ~/.pi/agent");
  return file;
}

function piDirectory(runDir: string, signIn: string) {
  const dir = agentDir(runDir, signIn);
  chmodSync(dir, 0o700);
  writeFileSync(join(dir, "settings.json"), JSON.stringify(PI_SETTINGS), { mode: 0o600 });
  return dir;
}

/** Removes Pi's directory only while its sign-in is still the link: a file there may be the renewed sign-in. */
function dropDirectory(dir: string, signIn: string): string {
  const link = join(dir, "auth.json");
  if (!lstatSync(link).isSymbolicLink() || readlinkSync(link) !== signIn) {
    return `left in place: ${short(link)} is no longer the link to the sign-in, and may hold the renewed one`;
  }
  rmSync(dir, { recursive: true });
  return "the link was removed";
}

const jsonl = (file: string): any[] =>
  (existsSync(file) ? readFileSync(file, "utf8").split("\n") : []).flatMap((l) => {
    try {
      return l.startsWith("{") ? [JSON.parse(l)] : [];
    } catch {
      // A killed run leaves its last line cut off.
      return [];
    }
  });

/** What may be kept of a message: nothing that looks like a credential. */
const redact = (text: string) =>
  /token (refresh|exchange)|device auth/i.test(text)
    ? "the sign-in could not be renewed"
    : text.replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+|Bearer\s+\S+|\b(sk|rt)[-_][\w.-]{16,}/g, "[redacted]");

async function reviewerRole() {
  const loaded = await loadDefinition(directorySource(root));
  if (!loaded.ok) throw new Error("the factory definition does not load");
  return loaded.definition.roles.reviewer!;
}

/** One run of Pi. With `probe` it gets no message, so it looks at the route and ends. */
async function runReviewer(world: World, config: PiConfig, dir: string, runDir: string) {
  const role = await reviewerRole();
  const under = join(runDir, config.probe ? "probe" : "model");
  const args = [
    ...world.launch.slice(1),
    ...isolation(PI_EXTENSION, TOOLS),
    "--system-prompt", role.instructions, "--append-system-prompt", "",
    "--model", world.model ?? `${PI_PROVIDER}/${PI_MODEL}`, "--thinking", "medium",
    "--agent-dir", dir, "--session-dir", join(under, "session"),
    ...(world.extra ?? []),
    ...(config.probe ? [] : [startMessage(config.brief)]),
  ];
  const started = Date.now();
  let failed: string | undefined;
  try {
    await spawnPi(args, {
      cwd: join(under, "cwd"), runs: join(under, "runs"), limitMs: world.limitMs, command: world.launch[0],
      env: { LEAN_PI: JSON.stringify(config), HOME: world.home },
    });
  } catch (error) {
    failed = redact((error as Error).message).slice(0, 500);
  }
  const elapsed = Date.now() - started;
  const output = existsSync(join(under, "runs")) ? readdirSync(join(under, "runs")) : [];
  return {
    failed,
    stuck: elapsed >= world.limitMs && /ended by/.test(failed ?? ""),
    minutes: elapsed / 60_000,
    guard: jsonl(config.log),
    events: output.flatMap((name) => jsonl(join(under, "runs", name))),
  };
}

/** Everything that may be checked without a model request. `problem` is why none may be sent. */
async function checkRoute(world: World, found: { clone: string; brief: string }, runDir: string) {
  const out: { problem?: string; route?: RouteFacts; piVersion: string; modelListed?: boolean; signIn?: string } = {
    piVersion: "unavailable",
  };
  const version = join(dirname(dirname(world.launch.at(-1)!)), "install/current-version");
  if (existsSync(version)) out.piVersion = readFileSync(version, "utf8").trim();
  let signIn: string;
  try {
    signIn = signInFile(world.home);
  } catch (error) {
    return { ...out, problem: (error as Error).message };
  }
  const dir = piDirectory(runDir, signIn);
  // Every return below is of `out` itself, so what `finally` adds to it reaches the caller.
  try {
    world.addTo?.(dir);
    const listed = spawnSync(
      world.launch[0]!,
      [...world.launch.slice(1), "--offline", "--no-extensions", "--no-mcp", "--agent-dir", dir, "--list-models"],
      { cwd: runDir, env: { ...piEnvironment(), HOME: world.home }, encoding: "utf8", timeout: 60_000 },
    );
    out.modelListed = `${listed.stdout}\n${listed.stderr}`.split("\n").some((l) => {
      const words = l.split(/\s+/);
      return words.includes(PI_PROVIDER) && words.includes(PI_MODEL);
    });
    if (!out.modelListed) return Object.assign(out, { problem: `Pi does not list ${PI_PROVIDER}/${PI_MODEL} for this sign-in` });
    const config = { ...found, log: join(runDir, "probe.jsonl"), probe: true, stub: world.stub };
    const probe = await runReviewer(world, config, dir, runDir);
    const seen = probe.guard.find((g) => g.probe !== undefined);
    if (!seen) return Object.assign(out, { problem: `the route could not be read: ${probe.failed ?? "no probe record"}` });
    return Object.assign(out, { route: (seen.probe ?? undefined) as RouteFacts | undefined, problem: (seen.problem ?? undefined) as string | undefined });
  } finally {
    out.signIn = dropDirectory(dir, signIn);
    // The sign-in in ~/.pi/agent may be out of date once Pi has written another, so nothing more is run.
    if (out.signIn.startsWith("left in place")) out.problem ??= out.signIn;
  }
}

/** Whether a tool's path is the brief or lies in the clone, apart from its Git directory. */
function allowedPath({ clone, brief }: { clone: string; brief: string }, path = "."): boolean {
  const real = (p: string) => (existsSync(p) ? realpathSync(p) : p);
  const [full, top] = [real(resolve(clone, path)), real(clone)];
  return full === real(brief) || (within(top, full) && !within(join(top, ".git"), full));
}

interface Request {
  n: number;
  usage: Usage | null;
  usd: number | null;
  stopReason: string | null;
}

/** Each request is priced by itself, then summed. A request whose usage is not known leaves the sum partial. */
function listPrice(requests: Request[]) {
  const priced = requests.flatMap((r) => (r.usd === null ? [] : [r.usd]));
  const label = !priced.length ? "unavailable" : priced.length < requests.length ? `partial (${priced.length} of ${requests.length})` : "complete";
  return { usd: priced.length ? sum(priced) : null, label };
}

/** What Pi's output and the guard's log say of one model run. */
function analyse(run: Awaited<ReturnType<typeof runReviewer>>, found: { clone: string; brief: string }) {
  const { guard, events } = run;
  const sent = guard.filter((g) => g.sent !== undefined).length;
  const routeContradiction: string | undefined = guard.find((g) => g.contradiction !== undefined)?.contradiction;
  const requests: Request[] = Array.from({ length: sent }, (_, i) => {
    const answer = guard.find((g) => g.answer?.n === i + 1)?.answer;
    const usage: Usage | null = answer?.usage ?? null;
    return { n: i + 1, usage, usd: usage && price(usage), stopReason: answer?.stopReason ?? null };
  });
  const refusals: string[] = [
    ...guard.flatMap((g) => (g.refused !== undefined ? [redact(String(g.refused))] : [])),
    ...guard.flatMap((g) => (g.blocked !== undefined && g.inference ? ["the gate blocked a request"] : [])),
  ];

  const calls = events.filter((e) => e.type === "tool_execution_start");
  const ends = new Map(events.filter((e) => e.type === "tool_execution_end").map((e) => [e.toolCallId, e]));
  const toolCalls: Record<string, number> = {};
  for (const call of calls) toolCalls[call.toolName] = (toolCalls[call.toolName] ?? 0) + 1;
  const target = (call: any) => redact(String(call.args?.path ?? call.args?.command ?? "")).slice(0, 300);
  const refusedCalls = calls.flatMap((call) => {
    const end = ends.get(call.toolCallId);
    if (!end?.isError) return [];
    const reason = (end.result?.content ?? []).map((c: any) => c.text ?? "").join(" ");
    return [{ tool: call.toolName as string, target: target(call), reason: redact(reason).slice(0, 300) }];
  });
  const contaminated = calls.flatMap((call) => {
    if (!TOOLS.includes(call.toolName)) return [`unexpected tool ${call.toolName}`];
    const read = call.toolName !== "review_diff" && ends.get(call.toolCallId)?.isError === false;
    return read && !allowedPath(found, call.args?.path) ? [`${call.toolName} read outside: ${target(call)}`] : [];
  });

  const last = events.findLast((e) => e.type === "message_end" && e.message.role === "assistant")?.message;
  const final = redact((last?.content ?? []).flatMap((c: any) => (c.type === "text" ? [c.text] : [])).join(""));
  const outcome = /^OUTCOME: \S+$/.test(final.trim().split("\n").at(-1)!.trim());
  const problem =
    routeContradiction ?? refusals[0] ?? run.failed ??
    (last?.stopReason !== "stop" ? `stop reason ${last?.stopReason ?? "none"}` : outcome ? undefined : "no final OUTCOME line");
  const status = run.stuck ? "stuck" : refusals.length || routeContradiction ? "refused" : problem ? "failed" : "completed";

  return {
    status,
    ...(routeContradiction && { routeContradiction }),
    reason: run.stuck ? "the run passed its time limit" : problem,
    minutes: run.minutes,
    requestsBuilt: guard.filter((g) => g.route !== undefined).length,
    modelCalls: sent,
    requests,
    listPriceEquivalent: listPrice(requests),
    toolCalls,
    refusedCalls,
    contaminated,
    sentPromptSha256: [...new Set(guard.flatMap((g) => (g.prompt ? [g.prompt as string] : [])))],
    responses: guard.flatMap((g) => (g.response ? [g.response] : [])),
    final,
  };
}

/** A contradiction that any used slot recorded holds for every later one. */
function assertUncontradicted(runs: string) {
  for (const name of existsSync(runs) ? readdirSync(runs) : []) {
    const file = join(runs, name, "result.json");
    if (existsSync(file) && JSON.parse(readFileSync(file, "utf8")).routeContradiction) {
      throw new Error(`run ${name} contradicted the owner's billing statement: ask the owner before another run`);
    }
  }
}

/** One slot, used once. Its `result.json` says how it ended, however it ended. */
async function replay(change: string, setup: string, attempt: string, world: World = liveWorld()) {
  if (setup === "A" || setup === "B") throw new Error("refused: setups A and B are historical and are not run again");
  if (setup !== "C" || !REPLAYED.includes(change) || !["1", "2"].includes(attempt)) {
    throw new Error("usage: replay.ts run <S1|S2|S3> C <1|2>");
  }
  const runs = join(world.scratch, "runs");
  mkdirSync(runs, { recursive: true, mode: 0o700 });
  const run = `${change}-C-${attempt}`;
  const runDir = join(runs, run);
  try {
    mkdirSync(runDir, { mode: 0o700 });
  } catch {
    throw new Error(`refused: slot ${run} is used, see ${short(join(runDir, "result.json"))}`);
  }
  let result: Record<string, any> = {
    run, change, status: "failed", reason: "the harness did not finish", startedAt: new Date().toISOString(),
    note: "US$ figures are list-price equivalents, not charges", billingAttestation: OWNER_ATTESTATION,
  };
  const save = () => writeFileSync(join(runDir, "result.json"), JSON.stringify(result, null, 2), { mode: 0o600 });
  save();
  let launched = false;
  let signIn: { file: string; dir: string } | undefined;
  try {
    assertUncontradicted(runs);
    const expected = world.expected(change);
    result.fixture = { verified: false };
    result.fixture = { verified: true, ...verifyFixture(expected) };
    result.promptSha256 = sha256((await reviewerRole()).instructions);
    const found = { clone: realpathSync(expected.clone), brief: realpathSync(expected.brief) };
    const checked = await checkRoute(world, found, runDir);
    Object.assign(result, { piVersion: checked.piVersion, modelListed: checked.modelListed, route: checked.route ?? null });
    result.signInCleanup = checked.signIn;
    if (checked.problem) {
      Object.assign(result, { status: "refused", reason: checked.problem, modelCalls: 0, requests: [], toolCalls: {} });
    } else {
      const file = signInFile(world.home);
      signIn = { file, dir: piDirectory(runDir, file) };
      world.addTo?.(signIn.dir);
      launched = true;
      const ran = await runReviewer(world, { ...found, log: join(runDir, "guard.jsonl"), stub: world.stub }, signIn.dir, runDir);
      Object.assign(result, analyse(ran, found));
      try {
        verifyFixture(expected);
        result.fixture.after = "unchanged";
      } catch (error) {
        result.fixture.after = (error as Error).message;
        result.contaminated.push("the fixture or brief changed");
      }
    }
  } catch (error) {
    Object.assign(result, { status: launched ? "failed" : "refused", reason: redact((error as Error).message) });
  } finally {
    if (signIn) result.signInCleanup = dropDirectory(signIn.dir, signIn.file);
    save();
  }
  return `${JSON.stringify(result, null, 2)}\n\nraw output (not committed): ${short(runDir)}`;
}

/** All checks of a run but the model request. Uses no slot. */
async function preflight(world: World = liveWorld()) {
  mkdirSync(world.scratch, { recursive: true, mode: 0o700 });
  const fixtures: Record<string, string> = {};
  let found: { clone: string; brief: string } | undefined;
  for (const change of REPLAYED) {
    try {
      const expected = world.expected(change);
      const seen = verifyFixture(expected);
      fixtures[change] = `verified: HEAD ${seen.head.slice(0, 10)}, change ${seen.identity}, clean, brief ${seen.briefSha256.slice(0, 12)}`;
      found ??= { clone: realpathSync(expected.clone), brief: realpathSync(expected.brief) };
    } catch (error) {
      fixtures[change] = (error as Error).message;
    }
  }
  const dir = mkdtempSync(join(world.scratch, "preflight-"));
  try {
    const bad = Object.entries(fixtures).find(([, text]) => !text.startsWith("verified"));
    const checked = found ? await checkRoute(world, found, dir) : { problem: "no fixture", piVersion: "unavailable" };
    let problem = bad ? `${bad[0]}: ${bad[1]}` : checked.problem;
    try {
      assertUncontradicted(join(world.scratch, "runs"));
    } catch (error) {
      problem ??= (error as Error).message;
    }
    return JSON.stringify(
      { mayRun: !problem, refusal: problem ?? null, modelRequests: 0, fixtures, ...checked, billingAttestation: OWNER_ATTESTATION },
      null, 2,
    );
  } finally {
    // Pi's directory inside is gone by now, unless its sign-in is no longer the link.
    if (!existsSync(join(dir, "pi-agents")) || !readdirSync(join(dir, "pi-agents")).length) {
      rmSync(dir, { recursive: true, force: true });
    }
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
/** The setups whose findings are scored: A, B and C's two rounds. */
const SCORED = ["A", "B", "C1", "C2"] as const;
const RECORDED: [id: string, defect: string, ...marks: [a: Mark, b: Mark, c1: Mark, c2: Mark]][] = [
  ["S1.1", "the restart test passes even if priority is lost", "missed", "missed", "required", "missed"],
  ["S2.1", "ADR number 0090 is taken", "required", "required", "required", "required"],
  ["S3.1", "same-worded questions collapse into one default", "missed", "note", "required", "required"],
  ["S3.2", "no test of must-ask after a lane definition", "required", "required", "required", "required"],
  ["S3.3", "no test that a grant's answers are left out", "required", "note", "missed", "missed"],
];

/** Notes of the recorded review that a replay made required: a difference in severity, not a new finding. */
const RAISED: [change: string, by: string, defect: string][] = [
  ["S1", "C2", "no test of the migration's `UPDATE`"],
  ["S3", "A B", "no test of the `keepDefaults` recovery after a killed run"],
  ["S3", "C1 C2", "a re-asked question loses its default before the question is stored"],
];

/** Required findings that the recorded review neither required nor noted, judged against the reviewed commit. */
const NEW_REQUIRED: [change: string, by: string, defect: string, verdict: string, evidence: string][] = [
  ["S1", "C1 C2", "the repository lock is never released if `grantTurn` and then `leaveLine` throw", "unclear",
    "`takeTurn` does skip `unlock` then; the lock is a SQLite handle that ends with the process, and no caller was shown to go on"],
  ["S1", "C1", "the ADR does not say that FIFO merge grants spend the diagnostic's budget", "valid",
    "`grantTurn` counts every merge (`next.merge &&`); ADR 0091 bounds \"priority merges\""],
  ["S1", "C1 C2", "no case of a second diagnostic's own budget (C1 also: of a dead reservation after the first grant)", "valid",
    "the bound test has one diagnostic and drops the dead ticket before any grant; `f2df107` added no such case"],
  ["S1", "C1", "no assertion that a merge waiting on the outside lock is not granted", "valid",
    "the test only checks that the call is pending; the code comment promises that the wait is no grant"],
  ["S1", "C2", "a FIFO merge follows two priority merges ahead of a waiting diagnostic", "invalid",
    "that merge joined before the diagnostic; the ADR bounds priority merges and lets a FIFO merge that joined first go first"],
  ["S1", "C2", "the bound test discards both roster reads, so a dead priority ticket's place is not asserted", "unclear",
    "true of that test; another roster test covers dead tickets, but not one with priority"],
  ["S2", "C1 C2", "inherited `GIT_CONFIG_PARAMETERS` overrides the hook suppression", "valid",
    "with Git 2.50.1 it beat a `GIT_CONFIG_COUNT` pair for `core.hooksPath`; `82ca654` sets only the latter"],
  ["S2", "C1", "Node passes `NODE_V8_COVERAGE` to a check although `env` omits it", "valid",
    "a child of `spawnSync` with a `PATH`-only `env` got it (Node 26.14)"],
  ["S2", "C1", "a pass from before the upgrade can satisfy a later check or merge", "unclear",
    "`findPass` keys on tree and command; the owner asked for the rule \"immediately at every gate\", but not about old passes"],
  ["S2", "C1", "the ADR omits the scratch variables that full runs and release checks get", "valid",
    "`full-check.ts:153` and `release-prepare.ts:149` add them; the ADR says a check must inherit only the baseline and its list. "
    + "The same line's no-token point is already in the ADR"],
  ["S2", "C1", "no case starts with existing `GIT_CONFIG_COUNT` pairs", "valid",
    "`wt.test.ts:18` deletes the variable; `82ca654` kept that"],
  ["S2", "C1 C2", "no second check shows that it cannot see the first check's variable through the wrapper", "valid",
    "the `heir` stage has one check; `check.test.ts` covers it only without the wrapper"],
  ["S2", "C1 C2", "no merge test changes `inheritEnv` alone", "valid",
    "`merge-candidate-checks.test.ts` and the home approval test change the command too; the plan calls a list edit a check change"],
  ["S2", "C1 C2", "the no-hint assertion on `npm ci` reads a successful bootstrap", "valid",
    "the refused candidate fails at `fixed`, after its `npm ci` passed; unchanged in `82ca654`"],
  ["S2", "C2", "`inheritEnv` can name `CHURN_DRIVER` and `CHURN_CONSOLE`", "unclear",
    "`MARKS` omits them and `release-update.ts:11` lists them; the ADR's \"such as\" does not say whether they count"],
  ["S2", "C2", "a failing assertion prints the agent's environment, with its secret", "valid",
    "`assert.match` on the `ps eww` output prints it on failure; `82ca654` still reads it that way"],
  ["S2", "C2", "the hook test never runs `churn check`, so the `filesTree` staging path is not exercised", "invalid",
    "the wrapper's own proofs call `filesTree` (`attempt.ts`, `passOrRun`), so the test's second attempt runs that path"],
  ["S3", "C1 C2", "a revision drops a default without a recorded correction", "unclear",
    "`withDefaults` does not require `decided`; the plan leaves that to the curator, as `69df238` does"],
  ["S3", "C1 C2", "the quote check accepts parts of words", "valid",
    "`includes` on the collapsed text takes `44` from `144`; the plan says \"word for word\""],
  ["S3", "C1 C2", "the pi stand-in ignores `terminate`", "valid",
    "`curate-env.ts` only calls `execute`, and no curator test reads `terminate`"],
  ["S3", "C1 C2", "the `AGENTS.md` note omits `assumeDefaults` and that external text needs `--external`", "unclear",
    "the note says \"separate from `--external`\"; the plan asks for \"the same facts\", its acceptance line for less; `69df238` kept it"],
  ["S3", "C2", "a confirmed answer, which the owner did not write, can remove a default", "unclear",
    "the plan excludes only grant answers, on purpose; the change's ADR says \"the owner's own words\""],
  ["S3", "A", "no test of `withRevisions` or `revisable`", "valid",
    "no test at the reviewed commit names them; the stand-in (`curate-env.ts:53`) only calls `execute`"],
  ["S2", "A", "three existing tests expect the old end of a failed check's log", "valid",
    "`runCheck` appends the hint line; the landed `82ca654` expects it, as in `merge-3.test.ts`"],
];

/** Every non-required note, by defect. The second column says who wrote it. */
const NOTES: [change: string, by: string, claim: string, verdict: string, why: string][] = [
  ["S1", "A B", "no test that the foreman's merge asks for priority", "valid", "none found in the tests"],
  ["S1", "A B", "no test of the `fifo` fallback when the factory does not load at a restart", "valid", "none found"],
  ["S1", "A B", "no test of the migration's `UPDATE`", "valid", "none found"],
  ["S1", "B", "after the switch is off, a `fifo` merge can be third ahead of a diagnostic", "valid", "follows from `grantOrder`"],
  ["S1", "A", "`ps` runs under the database write lock", "valid", "`grantTurn` → `occupies` → `startTime` runs `ps`"],
  ["S1", "A", "an import is left alone on a line", "valid", "`reconcile.ts:7`; cosmetic"],
  ["S1", "A B C2", "an ordinary merge leaves out the new ordering tests", "valid",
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

  // The scores of C were given to completed, uncontaminated runs only.
  assert.ok(PI_RUNS.every((r) => r.status === "completed" && !r.contaminated.length), "a run of C that must not be scored");
  const coverage = table(["recorded finding", "defect", ...SCORED], RECORDED);
  const has = (by: string, setup: string) => by.split(" ").includes(setup);
  const found = (at: number, ...marks: Mark[]) =>
    `${RECORDED.filter((r) => marks.includes(r[at + 2] as Mark)).length} of ${RECORDED.length}`;
  const added = (setup: string, verdict: string) =>
    String(NEW_REQUIRED.filter((f) => has(f[1], setup) && f[3] === verdict).length);
  const noted = (setup: string, verdict: string) => String(NOTES.filter((n) => has(n[1], setup) && n[3] === verdict).length);
  const per = (get: (setup: string, at: number) => string) => SCORED.map(get);
  const counts = table(
    ["count", ...SCORED],
    [
      ["recorded findings made required", ...per((_, at) => found(at, "required"))],
      ["recorded findings raised at all (required or note)", ...per((_, at) => found(at, "required", "note"))],
      ["recorded notes made required", ...per((setup) => String(RAISED.filter((f) => has(f[1], setup)).length))],
      ...["valid", "invalid", "unclear"].map((v) => [`new required findings: ${v}`, ...per((setup) => added(setup, v))]),
      ...["valid", "invalid", "unclear"].map((v) => [`notes: ${v}`, ...per((setup) => noted(setup, v))]),
    ],
  );
  const newRequired = table(["change", "raised by", "new required finding", "assessment", "evidence"], NEW_REQUIRED);
  const raised = table(["change", "made required by", "recorded note"], RAISED);
  const notes = table(["change", "raised by", "note", "assessment", "why"], NOTES);

  const [allRuns, piRequests, piTotal] = piTables(runs.map((r) => [
    r.run, "completed", r.minutes.toFixed(2), r.calls, r.tools, r.refused, r.input, r.read, r.write5m + r.write1h, r.output,
    r.usd.toFixed(4),
  ]));

  return [
    "#### Runs (A and B are the historical rows; C is `openai-codex/gpt-6.2-sol`)", allRuns!,
    "#### Requests of C (each priced by itself)", piRequests!,
    "#### C: all six slots (the sum of the requests above)", piTotal!,
    "#### Savings per matched change (measured; US$ is list price on measured tokens)", savings,
    "#### Cache effects (the first row is measured usage at list price; the others are modeled)", cache,
    "#### Coverage of the recorded required findings", coverage, counts,
    "#### Recorded notes made required", raised,
    "#### New required findings", newRequired,
    "#### Notes", notes,
  ].join("\n\n");
}

// ── The records of setup C ────────────────────────────────────────────────────────────────────────────────────────

interface PiRun {
  run: string;
  status: string;
  minutes: number;
  toolCalls: Record<string, number>;
  /** The tool and the path or pattern it was refused for. */
  refused: string[];
  contaminated: string[];
  /** One for each request sent: fresh input, cache read, cache write, output. Null when Pi did not say. */
  requests: ([number, number, number, number] | null)[];
}

/** Copied from each slot's `result.json`, so that the figures outlive the scratch directory. */
const PI_RUNS: PiRun[] = [
  {
    run: "S1-C-1", status: "completed", minutes: 1.69,
    toolCalls: { read: 25, review_diff: 1, grep: 7 },
    refused: [], contaminated: [],
    requests: [
      [1103, 0, 0, 66], [15108, 1100, 0, 70], [4957, 16205, 0, 14], [9249, 21159, 0, 111],
      [5223, 30405, 0, 129], [5116, 35625, 0, 262], [3574, 40738, 0, 139], [3988, 44309, 0, 490],
      [3105, 48294, 0, 150], [3403, 51396, 0, 352], [3495, 54796, 0, 102], [944, 58288, 0, 116],
      [490, 59229, 0, 474], [1135, 59716, 0, 709],
    ],
  },
  {
    run: "S2-C-1", status: "completed", minutes: 2.79,
    toolCalls: { read: 28, review_diff: 1, grep: 24, ls: 1 },
    refused: ["grep packages/cli/test/rules/adr-index.test.ts"], contaminated: [],
    requests: [
      [1100, 0, 0, 63], [15675, 1097, 0, 71], [13934, 16769, 0, 72], [11102, 30700, 0, 14],
      [23236, 41799, 0, 138], [4490, 65032, 0, 141], [4460, 69519, 0, 161], [5056, 73976, 0, 305],
      [5676, 79029, 0, 175], [3398, 84702, 0, 389], [4294, 88097, 0, 319], [4146, 92388, 0, 437],
      [1912, 96531, 0, 679], [3437, 98440, 0, 249], [2626, 101874, 0, 431], [4399, 104497, 0, 78],
      [1259, 108893, 0, 575], [3239, 110149, 0, 541], [780, 113385, 0, 780],
    ],
  },
  {
    run: "S3-C-1", status: "completed", minutes: 1.85,
    toolCalls: { read: 28, review_diff: 1, grep: 17 },
    refused: [], contaminated: [],
    requests: [
      [1103, 0, 0, 66], [15353, 1100, 0, 74], [6239, 16450, 0, 75], [7096, 22686, 0, 75],
      [6062, 29779, 0, 14], [18732, 35838, 0, 161], [10537, 54567, 0, 213], [9700, 65101, 0, 255],
      [6968, 74798, 0, 219], [899, 81763, 0, 516], [4565, 82659, 0, 407], [2936, 87221, 0, 321],
      [6496, 90154, 0, 543], [2554, 96647, 0, 720],
    ],
  },
  {
    run: "S1-C-2", status: "completed", minutes: 2.65,
    toolCalls: { read: 23, review_diff: 1, grep: 12 },
    refused: [], contaminated: [],
    requests: [
      [1103, 0, 0, 66], [15108, 1100, 0, 70], [4957, 16205, 0, 14], [9249, 21159, 0, 34],
      [2652, 30405, 0, 125], [7283, 33054, 0, 181], [2142, 40334, 0, 163], [6024, 42473, 0, 127],
      [338, 48494, 0, 199], [1482, 48829, 0, 280], [1440, 50308, 0, 209], [3064, 51745, 0, 168],
      [4066, 54806, 0, 335], [1076, 58869, 0, 205], [366, 59942, 0, 201], [1154, 60305, 0, 51],
      [2166, 61456, 0, 228], [664, 63619, 0, 75], [382, 64280, 0, 814],
    ],
  },
  {
    run: "S2-C-2", status: "completed", minutes: 2.34,
    toolCalls: { read: 28, review_diff: 1, grep: 27 },
    refused: ["read packages/definition/src/source.ts"], contaminated: [],
    requests: [
      [1100, 0, 0, 63], [15675, 1097, 0, 71], [10713, 16769, 0, 72], [14323, 27479, 0, 14],
      [23236, 41799, 0, 165], [7665, 65032, 0, 276], [6794, 72694, 0, 228], [5880, 79485, 0, 230],
      [3906, 85362, 0, 342], [5829, 89265, 0, 291], [2262, 95091, 0, 385], [4188, 97350, 0, 212],
      [2622, 101535, 0, 479], [2584, 104154, 0, 83], [981, 106735, 0, 1176], [1652, 107713, 0, 689],
    ],
  },
  {
    run: "S3-C-2", status: "completed", minutes: 2.04,
    toolCalls: { read: 28, review_diff: 1, grep: 22 },
    refused: [], contaminated: [],
    requests: [
      [1103, 0, 0, 66], [15353, 1100, 0, 14], [18732, 16450, 0, 74], [9963, 35179, 0, 71],
      [9329, 45139, 0, 119], [9926, 54465, 0, 159], [6095, 64388, 0, 174], [3996, 70480, 0, 186],
      [2988, 74473, 0, 232], [3668, 77458, 0, 196], [3953, 81123, 0, 207], [2110, 85073, 0, 512],
      [2095, 87180, 0, 563], [831, 89272, 0, 268], [2201, 90100, 0, 63], [1399, 92298, 0, 918],
    ],
  },
];

/** What `PI_RUNS` must hold for a `result.json`. */
const piRecord = (r: any): PiRun => ({
  run: r.run,
  status: r.status,
  minutes: Math.round(r.minutes * 100) / 100,
  toolCalls: r.toolCalls,
  refused: (r.refusedCalls ?? []).map((c: any) => `${c.tool} ${c.target}`),
  contaminated: r.contaminated ?? [],
  requests: r.requests.map((q: any) => q.usage && [q.usage.input, q.usage.read, q.usage.write1h, q.usage.output]),
});

const piUsageOf = ([input, read, write1h, output]: [number, number, number, number]): Usage =>
  ({ model: PI_MODEL, input, read, write5m: 0, write1h, output });

/** A sum over requests, which says so when it lacks some of them. */
function summed(values: (number | null)[], show: (v: number) => string = count) {
  const known = values.filter((v) => v !== null);
  if (!known.length) return "unavailable";
  return known.length < values.length ? `${show(sum(known))} partial (${known.length} of ${values.length})` : show(sum(known));
}

function piTables(historical: (string | number)[][]) {
  for (const record of PI_RUNS) {
    const file = join(scratch, "runs", record.run, "result.json");
    if (existsSync(file)) assert.deepEqual(record, piRecord(JSON.parse(readFileSync(file, "utf8"))), record.run);
  }
  const usd = (v: number) => v.toFixed(4);
  const all = table(
    ["run", "status", "minutes", "model calls", "tool calls", "refused calls", "fresh input", "cache read", "cache write", "output", "list-price equivalent US$"],
    [
      ...historical,
      ...PI_RUNS.map((r) => {
        const usage = r.requests.map((q) => q && piUsageOf(q));
        const of = (get: (u: Usage) => number, show?: (v: number) => string) => summed(usage.map((u) => u && get(u)), show);
        return [
          r.run, r.status, r.minutes.toFixed(2), r.requests.length, sum(Object.values(r.toolCalls)), r.refused.length,
          of((u) => u.input), of((u) => u.read), of((u) => u.write1h), of((u) => u.output), of(price, usd),
        ];
      }),
    ],
  );
  const card = PRICES[PI_MODEL]!;
  const requests = table(
    ["run", "request", "fresh input", "cache read", "cache write", "output", "rate tier", "list-price equivalent US$"],
    PI_RUNS.flatMap((r) =>
      r.requests.map((q, i) => {
        const id = [r.run, String(i + 1)];
        if (!q) return [...id, ...Array<string>(6).fill("unavailable")];
        const u = piUsageOf(q);
        const tier = u.input + u.read + u.write1h > card.over! ? "long" : "standard";
        return [...id, u.input, u.read, u.write1h, u.output, tier, price(u).toFixed(6)];
      })),
  );
  // Over every request of the six slots, so that one without usage, or a slot without a record, shows.
  const every = PI_RUNS.flatMap((r) => r.requests.map((q) => q && piUsageOf(q)));
  const over = (get: (u: Usage) => number, show?: (v: number) => string) => summed(every.map((u) => u && get(u)), show);
  const total = table(
    ["slots recorded", "model calls", "tool calls", "minutes", "fresh input", "cache read", "cache write", "output", "list-price equivalent US$, not a charge"],
    [[
      `${PI_RUNS.length} of ${REPLAYED.length * 2}`, every.length, sum(PI_RUNS.map((r) => sum(Object.values(r.toolCalls)))),
      sum(PI_RUNS.map((r) => r.minutes)).toFixed(2), over((u) => u.input), over((u) => u.read), over((u) => u.write1h),
      over((u) => u.output), over(price, usd),
    ]],
  );
  return [all, requests, total];
}

// ── The selfcheck ─────────────────────────────────────────────────────────────────────────────────────────────────

interface Turn {
  calls?: [string, object][];
  text?: string;
  /** Null sends none. */
  usage?: object | null;
  hang?: boolean;
  before?: () => void;
  headers?: Record<string, string>;
}

const STUB_USAGE = { input_tokens: 1000, output_tokens: 10, total_tokens: 1010, input_tokens_details: { cached_tokens: 400 } };

/** A local stand-in for the Codex endpoint: each request takes the next turn's tool calls, or its last word. */
async function stubProvider(turns: Turn[] = []) {
  const received: any[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    let body = Buffer.concat(chunks);
    if (request.headers["content-encoding"] === "zstd") body = zstdDecompressSync(body);
    received.push(JSON.parse(body.toString()));
    const n = received.length;
    const turn = turns[n - 1] ?? {};
    turn.before?.();
    response.writeHead(200, { "content-type": "text/event-stream", ...turn.headers });
    const send = (event: object) => response.write(`data: ${JSON.stringify(event)}\n\n`);
    send({ type: "response.created", response: { id: `resp_${n}` } });
    if (turn.hang) return;
    const items: any[] = turn.calls
      ? turn.calls.map(([name, args], i) => ({
          type: "function_call", id: `fc_${n}_${i}`, call_id: `call_${n}_${i}`, name, arguments: JSON.stringify(args),
        }))
      : [{
          type: "message", id: `msg_${n}`, role: "assistant", status: "completed",
          content: [{ type: "output_text", text: turn.text ?? "no findings\nOUTCOME: approve", annotations: [] }],
        }];
    items.forEach((item, output_index) => {
      const added = item.type === "message" ? { ...item, content: [] } : { ...item, arguments: "" };
      send({ type: "response.output_item.added", output_index, item: added });
      send({ type: "response.output_item.done", output_index, item });
    });
    const usage = turn.usage === null ? {} : { usage: turn.usage ?? STUB_USAGE };
    send({ type: "response.completed", response: { id: `resp_${n}`, status: "completed", ...usage } });
    response.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    received,
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** macOS refuses every connection of Pi and its children but to this host, whatever the harness does wrong. */
const OFFLINE = [
  "/usr/bin/sandbox-exec", "-p",
  '(version 1)(allow default)(deny network*)(allow network-outbound (remote ip "localhost:*"))',
];

async function selfcheck() {
  const passed: string[] = [];
  const check = async (name: string, run: () => unknown) => {
    await run();
    passed.push(`ok - ${name}`);
  };
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "lean-selfcheck-")));
  const pi = join(homedir(), ".pi/agent/bin/pi");
  try {
    await check("the barrier that the Pi runs below are under lets no connection leave this host", () => {
      const probe = "fetch('http://192.0.2.1/').then(() => console.log('sent'), (e) => console.log(e.cause.code))";
      const out = execFileSync(OFFLINE[0]!, [...OFFLINE.slice(1), process.execPath, "-e", probe], { encoding: "utf8" });
      assert.equal(out.trim(), "EPERM");
    });

    // A small fixture of its own, so that nothing here depends on the owner's records.
    const at = join(temp, "fixture");
    const clone = join(at, "repo");
    const brief = join(at, "brief.md");
    mkdirSync(clone, { recursive: true });
    const git = (...args: string[]) =>
      orderGit(["-C", clone, "-c", "user.name=s", "-c", "user.email=s@localhost", ...args], { encoding: "utf8" }).trim();
    git("init", "--quiet", "--initial-branch=main");
    writeFileSync(join(clone, "a.txt"), "one\n");
    writeFileSync(join(temp, "secret.txt"), "SECRET-MARK\n");
    symlinkSync(join(temp, "secret.txt"), join(clone, "link.txt"));
    symlinkSync(temp, join(clone, "folder"));
    git("add", "a.txt", "link.txt", "folder");
    git("commit", "--quiet", "-m", "base");
    const start = git("rev-parse", "main");
    git("checkout", "--quiet", "-b", "change");
    writeFileSync(join(clone, "a.txt"), "one\ntwo\n");
    git("commit", "--quiet", "-am", "change");
    writeFileSync(brief, "BRIEF-MARK\n");
    writeFileSync(join(at, "beside.txt"), "SECRET-MARK\n");
    const expected: Expected = {
      clone, brief, head: git("rev-parse", "HEAD"), start,
      identity: changeId(clone, "main").slice(6, 18), hash: sha256("BRIEF-MARK\n"),
    };

    const claims = (plan: string) => ({ "https://api.openai.com/auth": { chatgpt_account_id: "stub", chatgpt_plan_type: plan } });
    const fakeSignIn = (plan = "plus") => ({
      type: "oauth", access: `x.${Buffer.from(JSON.stringify(claims(plan))).toString("base64url")}.x`,
      refresh: "x", expires: 4e12, accountId: "stub",
    });
    let homes = 0;
    const fakeHome = (credential: object = fakeSignIn()) => {
      const home = join(temp, `home-${++homes}`);
      mkdirSync(join(home, ".pi/agent"), { recursive: true, mode: 0o700 });
      writeFileSync(join(home, ".pi/agent/auth.json"), JSON.stringify({ "openai-codex": credential }), { mode: 0o600 });
      return home;
    };
    let worlds = 0;
    const world = (stub: PiConfig["stub"], more: Partial<World> = {}): World => ({
      scratch: join(temp, `scratch-${++worlds}`), home: fakeHome(), launch: [...OFFLINE, pi], limitMs: 90_000,
      expected: () => expected, stub, ...more,
    });
    const resultOf = (w: World, run = "S1-C-1") => JSON.parse(readFileSync(join(w.scratch, "runs", run, "result.json"), "utf8"));
    const slot = async (w: World, attempt = "1") => {
      await replay("S1", "C", attempt, w);
      return resultOf(w, `S1-C-${attempt}`);
    };

    await check("the historical ledger is whole, a damaged copy is refused, and A/B's tables are unchanged", () => {
      assert.equal(readLedger(report).rows.length, 6);
      assert.match(ledgerSummary(), /^6 runs; US\$6\.603625 settled, US\$0\.000000 still reserved/);
      const copy = join(temp, "REPORT.md");
      const good = readFileSync(report, "utf8");
      for (const bad of [good.replace("1.184622 |", "0.000001 |"), good.replace(LEDGER[1], ""), good.replace("| 4.990000 |", "| -4 |")]) {
        assert.notEqual(bad, good);
        writeFileSync(copy, bad);
        assert.throws(() => readLedger(copy), /damaged ledger/);
      }
      assert.equal(good.split("<!-- summary:begin -->")[1]!.split("<!-- summary:end -->")[0]!.trim(), summary().trim());
    });

    await check("A, B, S4 and a third attempt are refused and take no slot", async () => {
      const w = world(undefined);
      for (const setup of ["A", "B"]) await assert.rejects(replay("S1", setup, "1", w), /historical/);
      await assert.rejects(replay("S4", "C", "1", w), /usage/);
      await assert.rejects(replay("S1", "C", "3", w), /usage/);
      assert.ok(!existsSync(w.scratch));
    });

    await check("the recorded fixtures of S1 to S3 are read from REPORT.md", () => {
      for (const change of REPLAYED) {
        const e = reported(change);
        for (const value of [e.head, e.start, e.identity]) assert.match(value, /^[0-9a-f]{10,12}$/);
        assert.match(e.hash, /^[0-9a-f]{64}$/);
      }
    });

    await check("a missing sign-in and one linked to a work installation are refused", () => {
      assert.throws(() => signInFile(join(temp, "nobody")), /no personal sign-in/);
      const linked = fakeHome();
      const work = join(linked, ".pi/agent-work");
      mkdirSync(work);
      renameSync(join(linked, ".pi/agent/auth.json"), join(work, "auth.json"));
      symlinkSync(join(work, "auth.json"), join(linked, ".pi/agent/auth.json"));
      assert.throws(() => signInFile(linked), /work installation/);
      const hard = fakeHome();
      mkdirSync(join(hard, ".pi/agent-work"));
      linkSync(join(hard, ".pi/agent/auth.json"), join(hard, ".pi/agent-work/auth.json"));
      assert.throws(() => signInFile(hard), /work installation/);
      const away = fakeHome();
      renameSync(join(away, ".pi/agent/auth.json"), join(temp, "elsewhere.json"));
      symlinkSync(join(temp, "elsewhere.json"), join(away, ".pi/agent/auth.json"));
      assert.throws(() => signInFile(away), /outside/);
    });

    await check("a sign-in that is no longer the link is left in place", () => {
      const home = fakeHome();
      const file = signInFile(home);
      const dir = piDirectory(join(temp, "kept"), file);
      assert.equal(statSync(dir).mode & 0o777, 0o700);
      assert.deepEqual(readdirSync(dir).sort(), ["auth.json", "settings.json"]);
      rmSync(join(dir, "auth.json"));
      writeFileSync(join(dir, "auth.json"), "{}");
      assert.match(dropDirectory(dir, file), /left in place/);
      assert.ok(existsSync(join(dir, "auth.json")) && existsSync(file));
    });

    await check("every uncertainty about the route is refused", () => {
      const good: RouteFacts = {
        provider: PI_PROVIDER, model: PI_MODEL, baseUrl: PI_BASE_URL, registered: [], status: "stored", usingOAuth: true,
        subscription: true, apiKeyAuth: false, signedWith: "OAuth", plan: "plus",
      };
      assert.equal(routeProblem(good), undefined);
      const bad: Partial<RouteFacts>[] = [
        { provider: "openai" }, { model: "gpt-6.3-astra" }, { baseUrl: `${PI_BASE_URL}/` }, { baseUrl: "https://example.com" },
        { signedBaseUrl: "https://example.com" }, { registered: [PI_PROVIDER] }, { status: "runtime" },
        { status: "environment" }, { status: "models_json_key" }, { status: undefined }, { usingOAuth: false },
        { signedWith: "OPENAI_API_KEY" }, { signedWith: undefined }, { apiKeyAuth: true }, { subscription: false },
        { plan: "business" }, { plan: "enterprise" }, { plan: "team" }, { plan: "self_serve_business_prolite" },
        { plan: "free" }, { plan: undefined },
      ];
      for (const plan of ["plus", "prolite", "pro", "promax"]) assert.equal(routeProblem({ ...good, plan }), undefined);
      for (const change of bad) assert.ok(routeProblem({ ...good, ...change }), JSON.stringify(change));
      assert.match(routeProblem(good, "http://example.com")!, /not local/);
      assert.equal(contradiction({}), undefined);
      for (const name of ["x-codex-credits-has-credits", "x-codex-credits-unlimited"]) {
        assert.equal(contradiction({ "x-codex-plan-type": "prolite", [name]: "True" }), undefined, name);
      }
      assert.ok(contradiction({ "x-codex-plan-type": "business" }));
    });

    await check("the gate lets one approved, signed request out and nothing else", async () => {
      const out: string[] = [];
      const real = (async (url: string) => (out.push(url), new Response())) as typeof fetch;
      const endpoint = `${PI_BASE_URL}/codex/responses`;
      const gate = wireGate(real, { endpoint, log: () => {} });
      const post = (url: string, token = "t") => gate.fetch(url, { headers: { authorization: `Bearer ${token}` } });
      await assert.rejects(post(endpoint), /blocked/);
      gate.approve("t");
      for (const [url, token] of [[endpoint, "other"], [`${endpoint}?x=1`, "t"], ["https://api.openai.com/v1/responses", "t"]]) {
        await assert.rejects(post(url!, token), /blocked/);
      }
      await post(endpoint);
      await assert.rejects(post(endpoint), /blocked/);
      await assert.rejects(post("https://auth.openai.com/oauth/token"), /blocked/);
      assert.deepEqual([out, gate.sent()], [[endpoint], 1]);
    });

    await check("the file tools refuse everything outside the clone and the brief", () => {
      const files = fileTools(clone, brief);
      assert.match(files.read(brief), /BRIEF-MARK/);
      assert.match(files.reviewDiff(), /^\+two$/m);
      const outside = [
        "../../secret.txt", join(temp, "secret.txt"), join(at, "beside.txt"), "link.txt", "folder/secret.txt", "folder",
        ".git/config", "/etc/hosts", fileURLToPath(report), join(root, "package.json"),
        join(homedir(), ".local/state/churn/x"), join(homedir(), ".claude/projects/x"),
      ];
      for (const path of outside) assert.throws(() => files.read(path), Error, path);
      for (const path of ["..", "folder", root, join(homedir(), ".claude/projects")]) {
        assert.throws(() => files.ls(path), Error, path);
        assert.throws(() => files.grep("SECRET", path), Error, path);
      }
      assert.equal(files.grep("SECRET"), "no match");
      for (const path of [undefined, brief, "a.txt"]) assert.ok(allowedPath({ clone, brief }, path));
      for (const path of outside) assert.ok(!allowedPath({ clone, brief }, path) || !existsSync(resolve(clone, path)), path);
    });

    const INHERITED = ["OPENAI_API_KEY", "OPENAI_BASE_URL", "CODEX_HOME", "PI_CODING_AGENT_DIR", "PI_LEAN_SENTINEL"];
    const stub = await stubProvider([
      { calls: [["review_diff", {}], ["read", { path: brief }]] },
      { calls: [["read", { path: "../../secret.txt" }], ["read", { path: "link.txt" }], ["ls", { path: ".." }], ["grep", { pattern: "SECRET", path: temp }]] },
      { calls: [["ls", {}]] },
    ]);
    const good = world({ url: stub.url });
    await check("four requests go out on a verified route, with four tools and no spending decision", async () => {
      const saved = INHERITED.map((name) => [name, process.env[name]] as const);
      for (const name of INHERITED) process.env[name] = "/nowhere/SENTINEL";
      let result;
      try {
        for (const name of Object.keys(piEnvironment())) assert.ok(["HOME", "USER", "TMPDIR", "LANG", "PATH"].includes(name), name);
        result = await slot(good);
      } finally {
        for (const [name, value] of saved) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      }
      assert.equal(result.status, "completed", result.reason);
      assert.equal(stub.received.length, 4);
      for (const request of stub.received) assert.deepEqual(offeredTools(request), TOOLS);
      assert.doesNotMatch(JSON.stringify(stub.received), /SECRET-MARK/);
      assert.deepEqual([result.modelCalls, result.requestsBuilt, result.requests.length], [4, 4, 4]);
      assert.deepEqual(result.requests[0].usage, { model: PI_MODEL, input: 600, read: 400, write5m: 0, write1h: 0, output: 10 });
      assert.equal(result.requests[3].stopReason, "stop");
      assert.equal(result.listPriceEquivalent.label, "complete");
      assert.deepEqual(result.toolCalls, { review_diff: 1, read: 3, ls: 2, grep: 1 });
      assert.deepEqual(result.refusedCalls.map((c: any) => c.tool).sort(), ["grep", "ls", "read", "read"]);
      assert.deepEqual(result.contaminated, []);
      assert.equal(result.fixture.after, "unchanged");
      assert.match(result.final, /OUTCOME: approve$/);
      const prompt = sentPrompt(stub.received[0]!)!;
      assert.ok(prompt.includes((await reviewerRole()).instructions));
      assert.deepEqual(result.sentPromptSha256, [sha256(prompt)]);
      assert.equal(result.billingAttestation, OWNER_ATTESTATION);
      const guard = readFileSync(join(good.scratch, "runs/S1-C-1/guard.jsonl"), "utf8");
      assert.doesNotMatch(guard, /approved|spent|worst|cap|SENTINEL/);
      const env: string[] = jsonl(join(good.scratch, "runs/S1-C-1/guard.jsonl")).find((g) => g.env).env;
      for (const name of INHERITED.filter((n) => n !== "PI_CODING_AGENT_DIR")) assert.ok(!env.includes(name), name);
      assert.doesNotMatch(JSON.stringify([result, guard]), new RegExp(fakeSignIn().access.replaceAll(".", "\\.")));
      assert.equal(result.signInCleanup, "the link was removed");
      assert.deepEqual(readdirSync(join(good.scratch, "runs/S1-C-1/pi-agents")), []);
      assert.equal(statSync(join(good.scratch, "runs/S1-C-1")).mode & 0o777, 0o700);
      assert.ok(existsSync(join(good.home, ".pi/agent/auth.json")));
    });
    stub.stop();

    await check("a used slot is refused and its record stays", async () => {
      const before = readFileSync(join(good.scratch, "runs/S1-C-1/result.json"), "utf8");
      await assert.rejects(replay("S1", "C", "1", good), /slot S1-C-1 is used/);
      assert.equal(readFileSync(join(good.scratch, "runs/S1-C-1/result.json"), "utf8"), before);
    });

    /** A run that must end with nothing received, here or at another local address. */
    const refused = async (why: RegExp, build: (url: string, other: string) => World, also: (result: any) => void = () => {}) => {
      const [main, other] = [await stubProvider(), await stubProvider()];
      try {
        const result = await slot(build(main.url, other.url));
        assert.equal(result.status, "refused", JSON.stringify(result));
        assert.match(result.reason, why);
        assert.deepEqual([main.received.length, other.received.length], [0, 0], result.reason);
        also(result);
      } finally {
        main.stop();
        other.stop();
      }
    };

    await check("the live endpoint's own settings pass the preflight, which sends nothing and takes no slot", async () => {
      const w = world(undefined);
      const seen = JSON.parse(await preflight(w));
      assert.deepEqual([seen.mayRun, seen.refusal, seen.modelRequests], [true, null, 0]);
      assert.deepEqual(
        [seen.route.baseUrl, seen.route.status, seen.route.signedWith, seen.route.subscription],
        [PI_BASE_URL, "stored", "OAuth", true],
      );
      assert.ok(!existsSync(join(w.scratch, "runs")));
    });
    const WORKSPACE = { "x-codex-plan-type": "business" };
    await check("an answer that only reports available credits stops nothing", async () => {
      const headers = { "x-codex-plan-type": "plus", "x-codex-credits-has-credits": "True" };
      const local = await stubProvider([{ calls: [["ls", {}]], headers }]);
      try {
        const result = await slot(world({ url: local.url }));
        assert.equal(result.status, "completed", result.reason);
        assert.equal(result.routeContradiction, undefined);
        assert.equal(local.received.length, 2);
      } finally {
        local.stop();
      }
    });
    await check("an answer from a plan that is not personal stops the run and every later slot", async () => {
      const local = await stubProvider([{ calls: [["ls", {}]], headers: WORKSPACE }]);
      try {
        const w = world({ url: local.url });
        const result = await slot(w);
        assert.equal(result.status, "refused", result.reason);
        assert.match(result.routeContradiction, /not personal/);
        assert.equal(local.received.length, 1);
        const next = await slot(w, "2");
        assert.equal(next.status, "refused");
        assert.match(next.reason, /ask the owner/);
        assert.equal(JSON.parse(await preflight(w)).mayRun, false);
        assert.equal(local.received.length, 1);
      } finally {
        local.stop();
      }
    });
    await check("an API key, stored or given, and a plan that is not personal are refused", async () => {
      await refused(/sign-in|list|read/, (url) => world({ url }, { home: fakeHome({ type: "api_key", key: "made-up" }) }));
      await refused(/from runtime/, (url) => world({ url }, { extra: ["--api-key", "made-up"] }));
      await refused(/plan \(business\)/, (url) => world({ url }, { home: fakeHome(fakeSignIn("business")) }));
      await refused(/no personal sign-in/, (url) => world({ url }, { home: join(temp, "nobody") }));
    });
    await check("a sign-in that Pi's directory no longer links to is kept and reported by preflight and a slot", async () => {
      const local = await stubProvider();
      try {
        let kept = "";
        const replaced = () => world({ url: local.url }, {
          addTo: (dir) => {
            kept = join(dir, "auth.json");
            rmSync(kept);
            writeFileSync(kept, JSON.stringify({ "openai-codex": fakeSignIn() }), { mode: 0o600 });
          },
        });
        const secret = new RegExp(fakeSignIn().access.replaceAll(".", "\\."));
        const first = await preflight(replaced());
        const seen = JSON.parse(first);
        assert.equal(seen.mayRun, false);
        assert.match(seen.signIn, /left in place/);
        assert.equal(seen.refusal, seen.signIn);
        assert.ok(lstatSync(kept).isFile());
        assert.doesNotMatch(first, secret);
        const result = await slot(replaced());
        assert.equal(result.status, "refused", JSON.stringify(result));
        assert.match(result.signInCleanup, /left in place/);
        assert.equal(result.reason, result.signInCleanup);
        assert.ok(lstatSync(kept).isFile());
        assert.doesNotMatch(JSON.stringify(result), secret);
        assert.equal(local.received.length, 0);
      } finally {
        local.stop();
      }
    });

    const models = (dir: string, providers: object) => writeFileSync(join(dir, "models.json"), JSON.stringify({ providers }));
    await check("another endpoint, provider or model is refused", async () => {
      await refused(/base URL/, (url, other) => world({ url, registerUrl: other }));
      await refused(/base URL/, (url, other) =>
        world({ url, noRegister: true }, { addTo: (dir) => models(dir, { "openai-codex": { baseUrl: other } }) }));
      await refused(/provider other/, (url, other) =>
        world({ url }, {
          model: "other/other-model",
          addTo: (dir) => models(dir, { other: { baseUrl: other, api: "openai-responses", apiKey: "made-up", models: [{ id: "other-model" }] } }),
        }));
      await refused(/model gpt-6\.3-astra/, (url) => world({ url }, { model: "openai-codex/gpt-6.3-astra" }));
      await refused(/could not be read/, () => world({ url: "http://192.0.2.1:80" }));
    });
    await check("the gate still sends nothing when the refusal does not abort Pi's request", async () => {
      const main = await stubProvider([{ calls: [["ls", {}]], headers: WORKSPACE }]);
      try {
        const w = world({ url: main.url, noAbort: true });
        const result = await slot(w);
        assert.equal(result.status, "refused", result.reason);
        assert.ok(jsonl(join(w.scratch, "runs/S1-C-1/guard.jsonl")).some((g) => g.blocked && g.inference));
        assert.equal(main.received.length, 1);
      } finally {
        main.stop();
      }
    });

    await check("fixture drift refuses before Pi starts, and the refusal is recorded", async () => {
      const drifts: [() => void, () => void][] = [
        [() => writeFileSync(join(clone, "new.txt"), "x"), () => rmSync(join(clone, "new.txt"))],
        [() => writeFileSync(brief, "BRIEF-MARK \n"), () => writeFileSync(brief, "BRIEF-MARK\n")],
        [() => git("checkout", "--quiet", "main"), () => git("checkout", "--quiet", "change")],
      ];
      for (const [drift, undo] of drifts) {
        drift();
        try {
          await refused(/differs from the record/, (url) => world({ url }), (result) => assert.equal(result.fixture.verified, false));
        } finally {
          undo();
        }
      }
      verifyFixture(expected);
      for (const e of [{ head: "0".repeat(40) }, { identity: "0".repeat(12) }, { start: "0".repeat(40) }]) {
        assert.throws(() => verifyFixture({ ...expected, ...e }), /differs/);
      }
    });

    const scripted = async (turns: Turn[], more: Partial<World> = {}) => {
      const local = await stubProvider(turns);
      try {
        return await slot(world({ url: local.url }, more));
      } finally {
        local.stop();
      }
    };
    await check("a request without usage leaves a partial total, and each request is priced by itself", async () => {
      const long = { input_tokens: 300_000, output_tokens: 1000, total_tokens: 301_000 };
      const result = await scripted([{ calls: [["ls", {}]], usage: long }, { calls: [["ls", {}]], usage: null }, {}]);
      assert.equal(result.status, "completed", result.reason);
      assert.equal(result.requests[0].usd, (300_000 * 4 + 1000 * 15) / 1e6);
      assert.equal(result.requests[1].usage, null);
      assert.equal(result.requests[1].usd, null);
      assert.equal(result.requests[2].usd, (600 * 2 + 400 * 0.1 + 10 * 10) / 1e6);
      assert.deepEqual(result.listPriceEquivalent, { usd: result.requests[0].usd + result.requests[2].usd, label: "partial (2 of 3)" });
      assert.deepEqual(listPrice([{ n: 1, usage: null, usd: null, stopReason: null }]), { usd: null, label: "unavailable" });
    });
    await check("an unexpected tool or a changed clone is contamination; no OUTCOME is a failure", async () => {
      const result = await scripted([{ calls: [["bash", { command: "cat /etc/hosts" }]], before: () => writeFileSync(join(clone, "new.txt"), "x") }, { text: "no verdict" }]);
      rmSync(join(clone, "new.txt"));
      assert.equal(result.status, "failed");
      assert.match(result.reason, /OUTCOME/);
      assert.deepEqual(result.contaminated, ["unexpected tool bash", "the fixture or brief changed"]);
      assert.equal(result.refusedCalls[0].tool, "bash");
    });
    await check("a stuck run is ended and recorded, its unanswered request without usage", async () => {
      const result = await scripted([{ calls: [["ls", {}]] }, { hang: true }], { limitMs: 8_000 });
      assert.equal(result.status, "stuck", result.reason);
      assert.deepEqual([result.modelCalls, result.requests[1].usage], [2, null]);
      assert.equal(result.listPriceEquivalent.label, "partial (1 of 2)");
      assert.equal(result.signInCleanup, "the link was removed");
      const cut = join(temp, "cut.jsonl");
      writeFileSync(cut, '{"a":1}\n{"b":');
      assert.deepEqual(jsonl(cut), [{ a: 1 }]);
    });
    await check("nothing that looks like a credential is kept", () => {
      for (const secret of [fakeSignIn().access.replace("x.", "eyJ0."), "Bearer abc", `sk-${"a".repeat(30)}`]) {
        assert.doesNotMatch(redact(`failed: ${secret}`), /eyJ0|abc|aaaa/);
      }
      assert.equal(redact('token refresh response missing fields: {"a":1}'), "the sign-in could not be renewed");
    });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  return [...passed, `${passed.length} checks passed; no model was called.`].join("\n");
}

const [command, ...rest] = process.argv.slice(2);
const flag = command === "run" ? undefined : rest[0];
const commands: Record<string, () => string | Promise<string>> = {
  account, select: selection, prepare, summary, preflight: () => preflight(),
  run: () => replay(rest[0]!, rest[1]!, rest[2]!), ledger: ledgerSummary, selfcheck,
};
if (!commands[command!]) {
  throw new Error("usage: replay.ts account|select|prepare|summary [--check | --write] | preflight | run <change> C <1|2> | ledger | selfcheck");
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
