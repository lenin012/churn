#!/bin/sh
# Passive by default. `--live-claude` and `--live-codex` each spend the order's one turn for that provider; the ledger at
# the end of REPORT.md forbids a second. `--codex-usage` asks Codex CLI's app server for its limits, with no model turn.
# Prints only allowlisted fields: never record content, raw output, errors or settings values.
SPIKE="$(cd "$(dirname "$0")" && pwd)" exec node --input-type=module - "$@" <<'EOF'
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { closeSync, fsyncSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const MODES = ["--live-claude", "--live-codex", "--codex-usage"];
if (args.length > 1 || args.some((a) => !MODES.includes(a))) throw new Error(`usage: measure.sh [${MODES.join(" | ")}]`);
const home = homedir();
const out = (label, value) => console.log(`${label}: ${JSON.stringify(value)}`);
const json = (path) => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return undefined; } };
const text = (v, re = /^[A-Za-z0-9 _.\/-]{1,40}$/) => (typeof v === "string" && re.test(v) ? v : undefined);
const num = (v) => (Number.isFinite(v) ? v : undefined);
const bool = (v) => (typeof v === "boolean" ? v : undefined);
const iso = (v) => text(v, /^\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:\d\d)$/);

// The only variables a child gets, so no key, base URL or provider switch reaches it.
const env = Object.fromEntries(["HOME", "PATH", "USER", "LOGNAME", "TERM", "TMPDIR"].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])));
const claude = (...argv) => { try { return execFileSync("claude", argv, { env, encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "ignore"] }); } catch { return ""; } };

function preflight() {
  const metered = /^(ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH_TOKEN$|CLAUDE_CONFIG_DIR$|AWS_BEARER_TOKEN_BEDROCK$)/;
  const reasons = Object.keys(process.env).filter((k) => metered.test(k)).map((k) => `environment ${k}`);
  const managed = "/Library/Application Support/ClaudeCode/managed-settings.json";
  try { statSync(managed); reasons.push("managed settings present"); } catch {}
  const settings = json(join(home, ".claude/settings.json"));
  if (settings?.apiKeyHelper) reasons.push("apiKeyHelper in user settings");
  for (const k of Object.keys(settings?.env ?? {})) if (metered.test(k)) reasons.push(`user settings env ${k}`);
  let auth = {};
  try { auth = JSON.parse(claude("auth", "status", "--json")); } catch {}
  const seen = { loggedIn: bool(auth.loggedIn), authMethod: text(auth.authMethod), apiProvider: text(auth.apiProvider), subscriptionType: text(auth.subscriptionType), apiKeySource: text(auth.apiKeySource) ?? "absent" };
  if (!(seen.loggedIn && seen.authMethod === "claude.ai" && seen.apiProvider === "firstParty" && ["pro", "max"].includes(seen.subscriptionType) && seen.apiKeySource === "absent"))
    reasons.push("subscription-only auth not established");
  out("auth", seen);
  out("refusals", reasons);
  return reasons.length === 0;
}

/** Rate-limit records that Claude Code left in its transcripts. */
function transcripts() {
  const start = Date.now();
  const root = join(home, ".claude/projects");
  const latest = {};
  let files = 0, hits = 0;
  const walk = (o, at) => {
    if (!o || typeof o !== "object") return;
    for (const [k, v] of Object.entries(o)) {
      if ((k === "quotaLimits" || k === "rate_limit_info") && v && typeof v === "object") {
        hits++;
        const type = text(v.rateLimitType, /^[a-z0-9_]{1,30}$/) ?? "unnamed";
        if (!latest[type] || at > latest[type].at)
          latest[type] = { at, status: text(v.status), resetsAt: num(v.resetsAt), utilization: num(v.utilization), overageStatus: text(v.overageStatus) };
      } else if (!["input", "toolUseResult", "content"].includes(k)) walk(v, at);
    }
  };
  let names = [];
  try { names = readdirSync(root, { recursive: true }); } catch {}
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue;
    let body;
    try { body = readFileSync(join(root, name), "utf8"); } catch { continue; }
    files++;
    for (const line of body.split("\n")) {
      if (!/quotaLimits|rate_limit_info/.test(line)) continue;
      try { const r = JSON.parse(line); walk(r, iso(r.timestamp) ?? ""); } catch {}
    }
  }
  out("transcripts", { files, hits, latestByWindow: latest, seconds: (Date.now() - start) / 1000 });
}

function passive() {
  out("version", text(claude("--version").trim(), /^[\d.]+ \(Claude Code\)$/));
  const help = claude("--help");
  out("flags", ["--print", "--output-format", "--include-hook-events", "--include-partial-messages", "--setting-sources", "--settings", "--safe-mode", "--bare", "--strict-mcp-config", "--tools", "--no-session-persistence", "--max-budget-usd", "--debug-file"]
    .filter((f) => help.includes(` ${f} `) || help.includes(` ${f}\n`)));
  out("usageSubcommand", /^ {2}(usage|status)\b/m.test(help));
  const stats = json(join(home, ".claude/stats-cache.json"));
  out("statsCache", stats ? { keys: Object.keys(stats).filter((k) => /^[A-Za-z]{1,40}$/.test(k)), lastComputedDate: text(stats.lastComputedDate, /^\d{4}-\d\d-\d\d$/) } : "absent");
  const settings = json(join(home, ".claude/settings.json"));
  out("userStatusLine", Boolean(settings?.statusLine));
  transcripts();
}

function live() {
  const report = join(process.env.SPIKE, "REPORT.md");
  if (readFileSync(report, "utf8").includes("<!-- turn:claude -->")) return out("live", "refused: the ledger already records a Claude turn");
  // Written and flushed before the launch, so that a crash still counts the turn.
  const record = (line) => { const fd = openSync(report, "a"); writeSync(fd, `${line}\n`); fsyncSync(fd); closeSync(fd); };
  const command = `claude -p /usage --model haiku --output-format stream-json --verbose --safe-mode --setting-sources "" --strict-mcp-config --tools "" --no-session-persistence`;
  record(`| claude | ${new Date().toISOString()} | \`${command}\` | launched | unknown | unknown | <!-- turn:claude -->`);
  const cwd = mkdtempSync(join(tmpdir(), "usage-probe-"));
  const start = Date.now();
  const run = spawnSync("claude", ["-p", "/usage", "--model", "haiku", "--output-format", "stream-json", "--verbose", "--safe-mode", "--setting-sources", "", "--strict-mcp-config", "--tools", "", "--no-session-persistence"],
    { cwd, env, encoding: "utf8", timeout: 60_000, maxBuffer: 8 << 20, stdio: ["ignore", "pipe", "ignore"] });
  const seconds = (Date.now() - start) / 1000;
  rmSync(cwd, { recursive: true, force: true });
  const types = [];
  let result;
  for (const line of (run.stdout ?? "").split("\n")) {
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    types.push([text(m.type), text(m.subtype)].filter(Boolean).join("/"));
    if (m.type === "system" && m.subtype === "init") out("init", { apiKeySource: text(m.apiKeySource), version: text(m.claude_code_version) });
    if (m.type === "rate_limit_event") {
      const r = m.rate_limit_info ?? {};
      out("rateLimitEvent", { status: text(r.status), rateLimitType: text(r.rateLimitType), resetsAt: num(r.resetsAt), utilization: num(r.utilization), overageStatus: text(r.overageStatus) });
    }
    if (m.type === "assistant") {
      const u = m.usage_report;
      out("usageReportPresent", Boolean(u));
      if (u) out("usageReport", {
        limits: u.rate_limits?.limits?.map((l) => ({ kind: text(l.kind), group: text(l.group), percent: num(l.percent), resets_at: iso(l.resets_at), model: text(l.scope?.model?.display_name), surface: text(l.scope?.surface?.display_name), severity: text(l.severity), is_active: bool(l.is_active) })) ?? null,
        extraUsageEnabled: bool(u.rate_limits?.extra_usage?.is_enabled),
      });
      // Only whole "Current ...: N% used" lines; the rest of the text may name projects and skills.
      const body = [m.message?.content].flat().map((c) => c?.text ?? "").join("\n");
      out("textRows", body.split("\n").map((l) => l.trim()).filter((l) => /^Current [A-Za-z0-9 ()-]{1,40}: \d{1,3}% used( · resets [A-Za-z0-9:, ()\/_]{1,60})?$/.test(l)));
    }
    if (m.type === "result") result = { is_error: bool(m.is_error), num_turns: num(m.num_turns), duration_ms: num(m.duration_ms), duration_api_ms: num(m.duration_api_ms), total_cost_usd: num(m.total_cost_usd), input_tokens: num(m.usage?.input_tokens), output_tokens: num(m.usage?.output_tokens), modelsUsed: Object.keys(m.modelUsage ?? {}).length };
  }
  out("eventTypes", types);
  out("result", result ?? null);
  out("process", { exit: run.status, timedOut: run.error?.code === "ETIMEDOUT", seconds });
  record(`| claude | ${new Date().toISOString()} | (same launch ended) | exit ${run.status}, ${seconds} s | turns ${result?.num_turns ?? "unknown"}, in ${result?.input_tokens ?? "unknown"}, out ${result?.output_tokens ?? "unknown"}, cost ${result?.total_cost_usd ?? "unknown"} USD | unknown |`);
}

// Codex. The factory's pi signs in with the owner's ~/.pi/agent/auth.json, by a link (packages/sf/src/pi.ts).
const PI_AUTH = join(home, ".pi/agent/auth.json");
const CODEX_AUTH = join(home, ".codex/auth.json");
const word = (v) => text(v, /^[a-z][a-z0-9_-]{0,29}$/);
const run = (command, argv) => spawnSync(command, argv, { env, encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "ignore"] }).stdout?.trim() ?? "";
const claims = (jwt) => { try { return JSON.parse(Buffer.from(jwt.split(".")[1], "base64url")); } catch { return {}; } };
const hoursTo = (ms) => (Number.isFinite(ms) ? Math.round((ms - Date.now()) / 36e5) : null);

/** Booleans, plan words and hours only: no token or identifier leaves this function. */
function logins() {
  const pi = json(PI_AUTH)?.["openai-codex"] ?? {};
  const cli = json(CODEX_AUTH) ?? {};
  const who = (jwt) => claims(jwt ?? "")["https://api.openai.com/auth"] ?? {};
  const a = who(pi.access), b = who(cli.tokens?.access_token);
  const same = (k) => (a[k] && b[k] ? a[k] === b[k] : null);
  return {
    pi: { type: word(pi.type), plan: word(a.chatgpt_plan_type), hoursLeft: hoursTo(pi.expires) },
    cli: { mode: word(cli.auth_mode), apiKeyStored: Boolean(cli.OPENAI_API_KEY), plan: word(b.chatgpt_plan_type), hoursLeft: hoursTo(claims(cli.tokens?.access_token ?? "").exp * 1000), hoursSinceRefresh: -hoursTo(Date.parse(cli.last_refresh)) },
    sameAccount: same("chatgpt_account_id"), sameUser: same("chatgpt_user_id"),
  };
}

/** A new pi directory like the factory's: the sign-in by link and nothing else, plus `settings`. */
function piDirectory(settings) {
  const root = mkdtempSync(join(tmpdir(), "usage-probe-"));
  const agent = join(root, "agent"), cwd = join(root, "cwd");
  mkdirSync(agent); mkdirSync(cwd);
  symlinkSync(PI_AUTH, join(agent, "auth.json"));
  writeFileSync(join(agent, "settings.json"), JSON.stringify(settings));
  return { root, agent, cwd };
}

/** Allowance field names, and Codex CLI's rate_limits records, in the JSONL files under `root`. */
function records(label, root, only = /./) {
  const start = Date.now();
  let files = 0, names = [], latest, withWindow = 0, count = 0;
  const keys = {};
  const walk = (o) => {
    if (!o || typeof o !== "object") return;
    for (const [k, v] of Object.entries(o)) {
      if (/^(x-codex[a-z0-9-]{0,60}|rate_?limits?[a-z_]{0,30}|used_percent)$/i.test(k)) keys[k] = (keys[k] ?? 0) + 1;
      walk(v);
    }
  };
  try { names = readdirSync(root, { recursive: true }); } catch {}
  for (const name of names) {
    if (!name.endsWith(".jsonl") || !only.test(name)) continue;
    let body;
    try { body = readFileSync(join(root, name), "utf8"); } catch { continue; }
    files++;
    for (const line of body.split("\n")) {
      if (!/x-codex|rate_?limit|used_percent/i.test(line)) continue;
      let r;
      try { r = JSON.parse(line); } catch { continue; }
      walk(r);
      const l = r.payload?.type === "token_count" && r.payload.rate_limits;
      if (!l) continue;
      count++;
      if (l.primary || l.secondary) withWindow++;
      const at = iso(r.timestamp) ?? "";
      const w = (x) => (x ? { used_percent: num(x.used_percent), window_minutes: num(x.window_minutes), resets_at: num(x.resets_at) } : null);
      if (!latest || at > latest.at) latest = { at, limit_id: word(l.limit_id), plan_type: word(l.plan_type), primary: w(l.primary), secondary: w(l.secondary) };
    }
  }
  out(label, { files, allowanceKeys: keys, ...(count && { tokenCountRecords: count, withAWindow: withWindow, latest }), seconds: (Date.now() - start) / 1000 });
}

function codexPassive() {
  out("piVersion", text(run("pi", ["--version"]), /^\d+\.\d+\.\d+$/));
  out("codexVersion", text(run("codex", ["--version"]), /^codex-cli [\d.]+$/));
  out("codexLogins", logins());
  const dir = piDirectory({});
  let check = {};
  try { check = JSON.parse(run("pi", ["auth", "check", "--provider", "openai-codex", "--no-refresh", "--json", "--agent-dir", dir.agent])); } catch {}
  rmSync(dir.root, { recursive: true, force: true });
  out("piAuthCheck", { status: word(check.status), provider: word(check.provider), authType: word(check.authType) });
  const state = join(home, ".local/state/software-factories");
  out("factoryPiSettings", json(join(state, "pi-agent/settings.json")) ? "present" : "absent");
  records("piSessions", join(home, ".pi/agent/sessions"));
  records("factoryRuns", state, /^(projects\/[^/]+\/)?(orders|lead|requests)\//);
  records("codexSessions", join(home, ".codex/sessions"));
}

// Loaded into the probe's pi. It writes only header names, numbers, short words and event types.
const EXTENSION = `
import { appendFileSync } from "node:fs";
const note = (o) => appendFileSync(process.env.PROBE_OUT, JSON.stringify(o) + "\\n");
export default (pi) => {
  pi.on("before_provider_request", () => { note({ request: 1 }); });
  pi.on("after_provider_response", (e) => {
    const codex = Object.entries(e.headers ?? {}).filter(([k]) => /^x-codex-[a-z0-9-]{1,60}$/.test(k));
    note({ status: e.status, headers: Object.fromEntries(codex.map(([k, v]) => [k,
      /(used-percent|window-minutes|reset-at|reset-after-seconds|over-secondary-limit-percent)$/.test(k) && /^\\d{1,12}(\\.\\d{1,4})?$/.test(v) ? Number(v)
      : /(plan-type|active-limit)$/.test(k) && /^[a-z_]{1,30}$/.test(v) ? v : "withheld"])) });
  });
  pi.on("provider_stream_event", (e) => {
    const d = e.data ?? {};
    const n = (v) => (Number.isFinite(v) ? v : undefined);
    const w = (x) => x && { used_percent: n(x.used_percent), window_minutes: n(x.window_minutes), reset_at: n(x.reset_at), reset_after_seconds: n(x.reset_after_seconds) };
    note({ event: /^[a-z0-9_.]{1,60}$/.test(d.type) ? d.type : "other",
      ...(d.type === "codex.rate_limits" && { rate_limits: { primary: w(d.rate_limits?.primary), secondary: w(d.rate_limits?.secondary) } }) });
  });
};
`;

/** Written and flushed before a launch, so that a crash still counts the turn. */
function ledger() {
  const report = join(process.env.SPIKE, "REPORT.md");
  return {
    spent: (provider) => readFileSync(report, "utf8").includes(`<!-- turn:${provider} -->`),
    record: (line) => { const fd = openSync(report, "a"); writeSync(fd, `${line}\n`); fsyncSync(fd); closeSync(fd); },
  };
}

function liveCodex() {
  const { spent, record } = ledger();
  if (spent("codex")) return out("live", "refused: the ledger already records a Codex turn");
  const { pi } = logins();
  out("piLogin", pi);
  // A token far from expiry is not refreshed, so the run does not write the owner's sign-in.
  if (!(pi.type === "oauth" && pi.hoursLeft >= 1)) return out("live", "refused: the factory's pi sign-in is missing, not OAuth, or due for a refresh");
  // SSE: the response headers reach extensions only there, and there is no fallback from a socket to repeat the request.
  const dir = piDirectory({ transport: "sse", retry: { enabled: false, maxRetries: 0, provider: { maxRetries: 0 } } });
  const extension = join(dir.root, "probe.ts"), notes = join(dir.root, "notes.jsonl");
  writeFileSync(extension, EXTENSION);
  const argv = ["--mode", "json", "-p", "--no-extensions", "-e", extension, "--no-builtin-tools", "--no-tools", "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files", "--no-approve", "--offline",
    "--system-prompt", "Reply with OK.", "--append-system-prompt", "", "--model", "openai-codex/gpt-6-luna", "--thinking", "off", "--no-session"];
  record(`| codex | ${new Date().toISOString()} | \`pi ${argv.map((a) => (a === extension ? "probe.ts" : /^[\w./-]+$/.test(a) ? a : `"${a}"`)).join(" ")} "Reply with OK."\` | launched | unknown | unknown | <!-- turn:codex -->`);
  const start = Date.now();
  const child = spawnSync("pi", [...argv, "--agent-dir", dir.agent, "Reply with OK."],
    { cwd: dir.cwd, env: { ...env, PROBE_OUT: notes }, encoding: "utf8", timeout: 60_000, killSignal: "SIGKILL", maxBuffer: 8 << 20, stdio: ["ignore", "pipe", "ignore"] });
  const seconds = (Date.now() - start) / 1000;
  let lines = [];
  try { lines = readFileSync(notes, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch {}
  rmSync(dir.root, { recursive: true, force: true });
  out("requests", lines.filter((l) => l.request).length);
  for (const l of lines.filter((l) => l.headers)) out("response", l);
  out("streamEventTypes", [...new Set(lines.flatMap((l) => (l.event ? [l.event] : [])))]);
  out("rateLimitEvents", lines.filter((l) => l.rate_limits).map((l) => l.rate_limits));
  let message;
  for (const line of (child.stdout ?? "").split("\n")) {
    try { const r = JSON.parse(line); if (r.type === "message_end" && r.message.role === "assistant") message = r.message; } catch {}
  }
  const usage = { input: num(message?.usage?.input), output: num(message?.usage?.output), costUsdAtListPrice: num(message?.usage?.cost?.total) };
  out("message", message ? { stopReason: text(message.stopReason), failed: Boolean(message.errorMessage), ...usage } : null);
  out("process", { exit: child.status, timedOut: child.error?.code === "ETIMEDOUT", seconds });
  record(`| codex | ${new Date().toISOString()} | (same launch ended) | exit ${child.status}, ${seconds} s | in ${usage.input ?? "unknown"}, out ${usage.output ?? "unknown"}, list price ${usage.costUsdAtListPrice ?? "unknown"} USD (not billed) | unknown |`);
}

/** Codex CLI's own login, which need not be the factory's. A new CODEX_HOME holds the sign-in link and nothing else. */
async function codexUsage() {
  const { cli, sameAccount } = logins();
  out("cliLogin", { ...cli, sameAccountAsFactory: sameAccount });
  // Codex refreshes a token near its end or about eight days old; neither may happen through the link.
  if (!(cli.mode === "chatgpt" && !cli.apiKeyStored && cli.hoursLeft >= 24 && cli.hoursSinceRefresh < 168))
    return out("codexUsage", "refused: the Codex CLI sign-in is missing, holds an API key, or may be refreshed");
  const root = mkdtempSync(join(tmpdir(), "usage-probe-"));
  symlinkSync(CODEX_AUTH, join(root, "auth.json"));
  const start = Date.now();
  const server = spawn("codex", ["app-server"], { cwd: root, env: { ...env, CODEX_HOME: root }, stdio: ["pipe", "pipe", "ignore"] });
  const send = (o) => server.stdin.write(`${JSON.stringify(o)}\n`);
  const reply = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(), 30_000);
    let buffer = "";
    server.on("error", () => resolve());
    server.stdout.setEncoding("utf8").on("data", (chunk) => {
      const parts = (buffer += chunk).split("\n");
      buffer = parts.pop();
      for (const part of parts) {
        let m;
        try { m = JSON.parse(part); } catch { continue; }
        if (m.id === 1) { send({ method: "initialized" }); send({ id: 2, method: "account/rateLimits/read" }); }
        if (m.id === 2) { clearTimeout(timer); resolve(m); }
      }
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "usage-probe", version: "0" } } });
  });
  server.kill("SIGKILL");
  await new Promise((r) => (server.exitCode !== null || server.signalCode ? r() : server.once("exit", r)));
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  const w = (x) => (x ? { usedPercent: num(x.usedPercent), windowDurationMins: num(x.windowDurationMins), resetsAt: num(x.resetsAt) } : null);
  const snapshot = (s) => s && { limitId: word(s.limitId), planType: word(s.planType), primary: w(s.primary), secondary: w(s.secondary), hasCredits: bool(s.credits?.hasCredits), unlimited: bool(s.credits?.unlimited), reached: word(s.rateLimitReachedType) ?? null, individualLimitPresent: Boolean(s.individualLimit) };
  out("codexUsage", reply?.result ? { rateLimits: snapshot(reply.result.rateLimits), limitIds: Object.keys(reply.result.rateLimitsByLimitId ?? {}).map((k) => word(k) ?? "other") } : { error: reply ? num(reply.error?.code) ?? "unknown" : "no reply" });
  out("seconds", (Date.now() - start) / 1000);
}

if (!args.length) { passive(); codexPassive(); }
else if (args[0] === "--live-codex") liveCodex();
else if (args[0] === "--codex-usage") await codexUsage();
else if (preflight()) live();
EOF
