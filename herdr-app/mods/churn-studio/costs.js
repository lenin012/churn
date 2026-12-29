// What `churn report` says a period cost, as the Costs page shows it. No Herdr imports: `node --test` runs this.

export const PERIODS = [1, 7, 30];

const KINDS = [["cacheCreation", "Cache creation"], ["output", "Output"], ["cacheRead", "Cache read"], ["input", "Fresh input"]];

// Dollars with cents, and none from $1,000.
export function usd(value) {
  const amount = Math.abs(value);
  if (amount > 0 && amount < 0.005) return "<$0.01";
  const digits = amount < 999.995 ? amount.toFixed(2) : String(Math.round(amount)).replace(/\B(?=(\d{3})+$)/g, ",");
  return `$${digits}`;
}

// A whole percentage, and "<1%" for what is there and would read as nothing.
export function percent(part) {
  if (part > 0 && part < 0.005) return "<1%";
  return `${Math.round(part * 100)}%`;
}

// Herdr's engine has no locale formatting.
export const counted = (value) => String(value).replace(/\B(?=(\d{3})+$)/g, ",");
export const plural = (count, word) => `${counted(count)} ${word}${count === 1 ? "" : "s"}`;

export const reworkLine = ({ rework }) =>
  rework ? `Rework took ${usd(rework.cost)} of this period, ${percent(rework.share)}.` : "";

export const periodName = (days) => (days === 1 ? "1 day" : `${days} days`);
export const beforeName = (days) => (days === 1 ? "the day before" : `the ${days} days before`);

const titled = (name) => name.charAt(0).toUpperCase() + name.slice(1);
export const roleName = (role) => titled(role.replace("rules-", "rules "));

// "claude-opus-5-6" reads "Claude Opus 5.6", and "gpt-6.2-sol" reads "GPT-6.2 Sol".
export function modelName(model) {
  if (model.startsWith("gpt-")) {
    const [, version, ...rest] = model.split("-");
    return [`GPT-${version}`, ...rest.map(titled)].join(" ");
  }
  return model.replace(/-(\d+)-(\d+)$/, " $1.$2").split(/[- ]/).map(titled).join(" ");
}

const shareOf = (part, whole) => (whole > 0 ? part / whole : 0);
const kindsOf = (byKind, total) => KINDS.map(([key, label]) => {
  const value = byKind?.[key] ?? 0;
  return { key, label, value, share: shareOf(value, total) };
});
const bySpend = (a, b) => b.total - a.total;
const pricedRuns = (part) => (part ? part.runs - part.unpricedRuns : 0);
// The two reports are read at almost the same time, so a difference of nothing can come out as a hair below it.
const less = (all, recent) => Math.max(0, (all ?? 0) - (recent ?? 0));

// `change`: `{amount, part}` against the period before, or null where there is nothing to compare with.
function changeOf(now, before) {
  if (now === null || before === null) return null;
  const amount = Math.abs(now - before) < 0.005 ? 0 : now - before;
  return { amount, part: shareOf(Math.abs(amount), before) };
}

// The period before is the report of twice the days less the report of the days.
export function readCosts(report, doubled) {
  const now = report?.usage?.window;
  const both = doubled?.usage?.window;
  if (!now?.byRole || !both?.byRole || !report.usage.settledOrders) throw new Error("the report has no usage");

  const total = now.listPriceUsd ?? 0;
  const priced = pricedRuns(now);
  const beforePriced = pricedRuns(both) - priced;
  const beforeTotal = beforePriced > 0 ? less(both.listPriceUsd, now.listPriceUsd) : null;
  const beforeLanded = both.ordersLanded === null || now.ordersLanded === null ? null : less(both.ordersLanded, now.ordersLanded);
  const beforePerLanding = beforeTotal !== null && beforeLanded > 0 ? beforeTotal / beforeLanded : null;
  const perLanding = priced > 0 ? now.listPriceUsdPerLanding : null;

  const roles = Object.entries(now.byRole).map(([role, part]) => {
    const earlier = both.byRole[role];
    const had = pricedRuns(earlier) - pricedRuns(part) > 0;
    const spent = part.listPriceUsd ?? 0;
    return {
      role,
      name: roleName(role),
      total: spent,
      runs: part.runs,
      unpriced: part.unpricedRuns,
      perRun: part.perRun?.listPriceUsd ?? null,
      share: shareOf(spent, total),
      change: had ? changeOf(spent, less(earlier.listPriceUsd, part.listPriceUsd)) : null,
      wrongLifetimeRuns: part.wrongLifetimeRuns ?? null,
    };
  }).sort(bySpend);

  const models = Object.entries(now.byModel).map(([model, part]) => ({ model, name: modelName(model), total: part.listPriceUsd ?? 0 }))
    .sort(bySpend);
  const modelTotal = models.reduce((sum, m) => sum + m.total, 0);

  const failed = now.failedAttempts;
  const rework = now.rework?.runs ? now.rework.listPriceUsd : null;
  const wrong = roles.filter((r) => r.wrongLifetimeRuns !== null);
  return {
    total,
    runs: now.runs,
    priced,
    unpriced: now.unpricedRuns,
    // Null: Churn does not know it, as some finished orders have no landing date.
    landed: now.ordersLanded,
    undated: report.usage.settledOrders.undatedGroups ?? 0,
    perLanding,
    change: changeOf(perLanding, beforePerLanding),
    // Whether there is any spend before this period to compare with.
    compared: beforePriced > 0,
    before: { perLanding: beforePerLanding, total: beforeTotal, landed: beforeLanded },
    kinds: kindsOf(now.listPriceUsdByKind, total),
    roles,
    models: models.map((m) => ({ ...m, share: shareOf(m.total, modelTotal) })),
    orders: report.usage.settledOrders.orders
      .map((o) => ({ id: o.id, title: o.title ?? null, landed: o.landed, runs: o.runs, cost: o.listPriceUsd, partial: o.partial }))
      .sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1)),
    failed: {
      cost: failed.listPriceUsd ?? (failed.runs ? null : 0),
      runs: failed.runs,
      unpriced: failed.unpricedRuns,
      share: shareOf(failed.listPriceUsd ?? 0, total),
    },
    rework: rework === null ? null : { cost: rework, share: shareOf(rework, total) },
    wrongLifetime: wrong.length
      ? { runs: wrong.reduce((sum, r) => sum + r.wrongLifetimeRuns, 0), roles: wrong.filter((r) => r.wrongLifetimeRuns > 0).map((r) => r.name) }
      : null,
  };
}

// Minutes as a length of time: "0.5 min", "42 min", "2 h 22 min", "3 d 4 h".
export function duration(minutes) {
  if (minutes < 10) return `${Math.round(minutes * 10) / 10} min`;
  const whole = Math.round(minutes);
  if (whole < 60) return `${whole} min`;
  if (whole < 1440) return `${Math.floor(whole / 60)} h ${whole % 60} min`;
  const hours = Math.round(whole / 60);
  return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

// Why one order cost what it did, from `churn timing <id> --json`.
export function readTiming(timing) {
  const one = timing?.timings?.[0];
  if (!one?.lifetime || !one.roles) throw new Error("the answer has no timing");
  const { lifetime, changedLines } = one;
  const total = lifetime.listPriceUsd;
  const roles = Object.entries(one.roles).map(([role, part]) =>
    ({ name: roleName(role), runs: part.runs, minutes: part.minutes, cost: part.listPriceUsd ?? null }));
  return {
    total,
    kinds: kindsOf(lifetime.listPriceUsdByKind, total),
    runs: lifetime.runs,
    unpriced: lifetime.unpricedRuns,
    floorMinutes: one.floorMinutes,
    changedLines,
    perLine: total !== null && changedLines > 0 ? total / changedLines : null,
    roles,
    // The whole life counts the curator's and foreman's runs too, which have no role row.
    otherRuns: Math.max(0, lifetime.runs - roles.reduce((sum, role) => sum + role.runs, 0)),
  };
}

// What a finished order is called when nothing gives its title: the words of its slug, or the start of a feature's id.
function fallbackName(id) {
  if (/^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(id)) return `Feature ${id.slice(0, 8)}`;
  return titled(id.slice(id.indexOf("/") + 1).replaceAll("-", " "));
}

// A settled order of the report, with its order in the roster (by its own id, or as the feature it lands) and its
// name. `titled`: the name is a title, from the report or else the roster.
export function orderLabel(project, settled) {
  const feature = project.features?.find((f) => f.feature === settled.id);
  const order = project.orders.find((o) => o.order === (feature ? feature.order : settled.id));
  const title = settled.title || feature?.title || order?.title || null;
  return { order: order ?? null, name: title ?? fallbackName(settled.id), titled: Boolean(title) };
}
