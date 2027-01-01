import { partRuns, priceOf, type PriceCard } from "./list-price.ts";
import { runsInWindow } from "./report-usage.ts";
import type { Run } from "./run-usage.ts";

const METHOD = "The comparison replaces runs per landing, then tokens per run, then price per token, and credits combined effects to the later factor.";
type Window = { from: number; to: number; ordersLanded: number | null; listPriceUsdPerLanding: number | null };
type Totals = { runs: number; tokens: number; price: number };

function aggregate(runs: Run[], card: PriceCard, window: Window) {
  const roles = new Map<string, Totals>();
  const unpriced: { runId: string; role: string; orderId: string | null; requestId: string | null; reason: string }[] = [];
  for (const run of runsInWindow(runs, window.from, window.to)) {
    const price = priceOf(run, card);
    if ("unpriced" in price) {
      unpriced.push({ runId: run.runId, role: run.role, orderId: run.orderId, requestId: run.requestId, reason: price.unpriced });
      continue;
    }
    const total = roles.get(run.role) ?? { runs: 0, tokens: 0, price: 0 };
    total.runs++;
    for (const part of partRuns(run)) total.tokens += part.inputTokens! + part.cacheReadTokens! + part.cacheCreationTokens! + part.outputTokens!;
    total.price += price.usd.input + price.usd.cacheRead + price.usd.cacheCreation + price.usd.output;
    roles.set(run.role, total);
  }
  const reason = window.ordersLanded === null ? "unknown landing count" : window.ordersLanded === 0 ? "zero landings"
    : window.listPriceUsdPerLanding === null ? "unavailable list price" : null;
  return { roles, disclosure: { unpricedRuns: unpriced.length, unpriced, reason } };
}

export function priceChangeOf(runs: Run[], card: PriceCard, previous: Window, current: Window) {
  const a = aggregate(runs, card, previous);
  const b = aggregate(runs, card, current);
  const disclosures = { previous: a.disclosure, current: b.disclosure };
  if (a.disclosure.reason || b.disclosure.reason) return { ...disclosures, roles: undefined, contributions: undefined,
    sum: undefined, remainder: undefined };
  const names = [...new Set([...a.roles.keys(), ...b.roles.keys()])].sort();
  const states = names.map((role) => {
    const x = a.roles.get(role) ?? { runs: 0, tokens: 0, price: 0 };
    const y = b.roles.get(role) ?? { runs: 0, tokens: 0, price: 0 };
    const xr = x.runs / previous.ordersLanded!;
    const yr = y.runs / current.ordersLanded!;
    const xt = x.runs ? x.tokens / x.runs : y.tokens / y.runs;
    const yt = y.runs ? y.tokens / y.runs : x.tokens / x.runs;
    const xp = x.tokens ? x.price / x.tokens : y.tokens ? y.price / y.tokens : 0;
    const yp = y.tokens ? y.price / y.tokens : x.tokens ? x.price / x.tokens : 0;
    const first = x.price / previous.ordersLanded!;
    const last = y.price / current.ordersLanded!;
    let second = xr === yr ? first : yr * xt * xp;
    let third = xp === yp ? last : yr * yt * xp;
    if (xt === yt) {
      if (xr === yr || xp !== yp) third = second;
      else second = third;
    }
    return [first, second, third, last];
  });
  const cumulative = [0, 0, 0, 0];
  const boundaries = [0, 0, 0, 0];
  const project = [0, 0, 0];
  const roles = names.map((role, index) => {
    states[index]!.forEach((cost, state) => { cumulative[state]! += cost; });
    const rounded = cumulative.map((cost) => Math.round(cost * 10000));
    if (index === names.length - 1) {
      rounded[0] = Math.round(previous.listPriceUsdPerLanding! * 10000);
      rounded[3] = Math.round(current.listPriceUsdPerLanding! * 10000);
      for (let state = 1; state < 3; state++) {
        if (cumulative[state] === cumulative[state - 1]) rounded[state] = rounded[state - 1]!;
      }
      for (let state = 2; state > 0; state--) {
        if (cumulative[state] === cumulative[state + 1]) rounded[state] = rounded[state + 1]!;
      }
    }
    const allocated = rounded.map((boundary, state) => {
      const value = boundary - boundaries[state]!;
      boundaries[state] = boundary;
      return value;
    });
    const contributions = [0, 1, 2].map((i) => allocated[i + 1]! - allocated[i]!);
    contributions.forEach((value, i) => { project[i]! += value; });
    return { role, runsPerLanding: contributions[0]! / 10000, tokensPerRun: contributions[1]! / 10000,
      pricePerToken: contributions[2]! / 10000 };
  });
  const total = project.reduce((sum, value) => sum + value, 0);
  return { ...disclosures, roles, contributions: { runsPerLanding: project[0]! / 10000, tokensPerRun: project[1]! / 10000,
    pricePerToken: project[2]! / 10000 }, sum: total / 10000,
    remainder: (Math.round(current.listPriceUsdPerLanding! * 10000) - Math.round(previous.listPriceUsdPerLanding! * 10000) - total) / 10000 };
}

export function priceChangeText(change: ReturnType<typeof priceChangeOf>): string[] {
  const lines = ["", "Why the price per landing changed", `  ${METHOD}`];
  for (const name of ["previous", "current"] as const) {
    const window = change[name];
    lines.push(`  ${name}: ${window.reason ?? "available"}; unpricedRuns: ${window.unpricedRuns}`);
    for (const run of window.unpriced) lines.push(`    ${run.runId}, role: ${run.role}, orderId: ${run.orderId}, requestId: ${run.requestId}, reason: ${run.reason}`);
  }
  if (change.contributions) {
    const amounts = (values: typeof change.contributions) => Object.entries(values).map(([key, value]) => `${key}: $${value.toFixed(4)}`).join(", ");
    for (const { role, ...values } of change.roles!) lines.push(`  ${role}: ${amounts(values)}`);
    lines.push(`  contributions: ${amounts(change.contributions)}`, `  sum: $${change.sum!.toFixed(4)}`,
      `  remainder: $${change.remainder!.toFixed(4)}`);
  }
  return lines;
}
