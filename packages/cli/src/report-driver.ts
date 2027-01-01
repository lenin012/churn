import { readTimedUsage, type TimedUsage } from "@churn/agents";
import { readFileSync } from "node:fs";
import type { DriverSession } from "./db.ts";
import { priceOf, type PriceCard } from "./list-price.ts";

export function driverSection(sessions: DriverSession[], from: number, to: number, card: PriceCard) {
  const entries: { sessionId: string; usage: TimedUsage }[] = [];
  const unreadableSessions: string[] = [];
  const codexNotCounted: string[] = [];
  for (const session of sessions) {
    if (session.harness === "codex") {
      let timestamps: number[] = [];
      try {
        timestamps = readFileSync(session.transcriptPath!, "utf8").split("\n").flatMap((line) => {
          try {
            const entry = JSON.parse(line);
            const at = Date.parse(entry.timestamp);
            return entry.type === "event_msg" && entry.payload?.type === "token_count" && Number.isFinite(at) ? [at] : [];
          } catch { return []; }
        });
      } catch { /* The observation still discloses an unavailable transcript. */ }
      if (timestamps.some((at) => at >= from && at < to) ||
          (!timestamps.length && Date.parse(session.startedAt) >= from && Date.parse(session.startedAt) < to)) {
        codexNotCounted.push(session.sessionId);
      }
      continue;
    }
    const usage = session.transcriptPath ? readTimedUsage(session.transcriptPath) : undefined;
    if (!usage) {
      if (Date.parse(session.startedAt) >= from && Date.parse(session.startedAt) < to) unreadableSessions.push(session.sessionId);
      continue;
    }
    for (const entry of usage) {
      if (Date.parse(entry.timestamp) >= from && Date.parse(entry.timestamp) < to) entries.push({ sessionId: session.sessionId, usage: entry });
    }
  }
  if (!entries.length && !unreadableSessions.length && !codexNotCounted.length) return undefined;
  const summarize = (rows: typeof entries, missing: number) => {
    const tokens = { input: 0, cacheRead: 0, cacheCreation: 0, cacheCreation5m: 0, cacheCreation1h: 0, output: 0 };
    let listPriceUsd: number | null = null;
    let oneHourRate = false;
    const unpriced = new Set<string>();
    for (const { sessionId, usage } of rows) {
      const t = usage.tokens;
      tokens.input += t.input; tokens.cacheRead += t.cacheRead; tokens.cacheCreation += t.cacheCreation;
      tokens.output += t.output;
      tokens.cacheCreation5m += usage.cacheLifetimes?.fiveMinutes ?? 0;
      tokens.cacheCreation1h += usage.cacheLifetimes?.oneHour ?? 0;
      const price = priceOf({ model: usage.model, inputTokens: t.input, cacheReadTokens: t.cacheRead,
        cacheCreationTokens: t.cacheCreation, outputTokens: t.output,
        cacheCreation5mTokens: usage.cacheLifetimes?.fiveMinutes ?? null,
        cacheCreation1hTokens: usage.cacheLifetimes?.oneHour ?? null, harness: "claude-code" }, card);
      if ("unpriced" in price) unpriced.add(sessionId);
      else {
        listPriceUsd = (listPriceUsd ?? 0) + Object.values(price.usd).reduce((a, b) => a + b, 0);
        oneHourRate ||= price.oneHourRate;
      }
    }
    return { sessions: new Set(rows.map(({ sessionId }) => sessionId)).size + missing, tokens, listPriceUsd,
      partial: unpriced.size > 0 || missing > 0, unpricedSessions: [...unpriced].sort(), oneHourRate };
  };
  const models = [...new Set(entries.map(({ usage }) => usage.model).filter((model): model is string => model !== null))].sort();
  return {
    basis: "API list-price equivalents, not a bill. Unsplit Claude Code cache writes that were priced use the 1-hour rate.",
    ...summarize(entries, unreadableSessions.length + codexNotCounted.length),
    ...(!entries.length && codexNotCounted.length > 0 && !unreadableSessions.length && { tokens: null }),
    unreadableSessions: unreadableSessions.sort(),
    byModel: Object.fromEntries(models.map((model) => [model, summarize(entries.filter((entry) => entry.usage.model === model), 0)])),
    withoutModel: !entries.length && codexNotCounted.length > 0 && !unreadableSessions.length ? null :
      summarize(entries.filter((entry) => entry.usage.model === null), 0),
    ...(codexNotCounted.length && { codexNotCounted: codexNotCounted.sort(),
      codexDisclosure: "Codex sessions not counted: interactive timestamp, baseline and model attribution are not established." }),
  };
}

export function driverText(driver: NonNullable<ReturnType<typeof driverSection>>): string[] {
  const lines = (key: string, value: unknown, indent: string): string[] => {
    if (Array.isArray(value)) return [`${indent}${key}: ${value.join(", ") || "none"}`];
    if (value === null || typeof value !== "object") return [`${indent}${key}: ${value === null ? "not recorded" : value}`];
    const object = value as Record<string, unknown>;
    return [`${indent}${key}:`, ...Object.entries(object).flatMap(([name, v]) =>
      name === "listPriceUsd" && v !== null && object.partial
        ? [`${indent}  ${name}: ${v} (partial)`] : lines(name, v, `${indent}  `))];
  };
  return ["", "Driver", ...Object.entries(driver).flatMap(([key, value]) =>
    key === "listPriceUsd" && value !== null && driver.partial ? [`  ${key}: ${value} (partial)`] : lines(key, value, "  "))];
}
