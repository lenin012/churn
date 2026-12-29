// `account`: where the tokens of three recent build reviews went. Reads brief.md, attempt.json and the transcript that
// attempt.json names, and only lists directories otherwise. Prints no message text, so no private content leaves them.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readDirection } from "../../packages/agents/src/direction.ts";

const orders = process.env.LEAN_ORDERS_DIR ?? join(homedir(), ".local/state/churn/projects/churn/orders");
// Later reviews would otherwise change the selection.
const cutoff = "2026-12-29T03:30:00Z";
const stageText = readFileSync(new URL("../../.factory/stages/review.md", import.meta.url), "utf8").trim();
const report = new URL("./REPORT.md", import.meta.url);
const markers = ["<!-- account:begin -->", "<!-- account:end -->"] as const;

const short = (path: string) => path.replace(homedir(), "~");
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const count = (n: number) => Math.round(n).toLocaleString("en-US");
const table = (head: string[], rows: (string | number)[][]) =>
  [head, head.map(() => "---"), ...rows]
    .map((row) => `| ${row.map((v) => (typeof v === "number" ? count(v) : v)).join(" | ")} |`)
    .join("\n");

// Fitted to the CLI's own costUSD for Opus 5.6, in US$ per million tokens; `reconcile` checks it. Not an official list.
const rates = { input: 4, output: 20, read: 0.2, write1h: 8 };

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

const [command, flag] = process.argv.slice(2);
if (command !== "account") throw new Error("usage: replay.ts account [--check | --write]");
const output = await account();
if (!flag) console.log(output);
else {
  const [before, rest] = readFileSync(report, "utf8").split(markers[0]);
  const [held, after] = rest!.split(markers[1]);
  if (flag === "--write") writeFileSync(report, `${before}${markers[0]}\n\n${output}\n\n${markers[1]}${after}`);
  else if (held!.trim() !== output.trim()) throw new Error("REPORT.md's tables differ from this run");
  else console.log("REPORT.md's tables match");
}
