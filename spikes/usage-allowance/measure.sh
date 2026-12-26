#!/bin/sh
# Passive by default. `--live-claude` spends the order's one Claude turn; the ledger at the end of REPORT.md forbids a second.
# Prints only allowlisted fields: never record content, raw output, errors or settings values.
SPIKE="$(cd "$(dirname "$0")" && pwd)" exec node --input-type=module - "$@" <<'EOF'
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, fsyncSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
if (args.some((a) => a !== "--live-claude")) throw new Error("usage: measure.sh [--live-claude]");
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

if (!args.length) passive();
else if (preflight()) live();
EOF
