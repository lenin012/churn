import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { modelName, percent, plural, readCosts, reworkLine, roleName, rosterOrder, usd } from "./costs.js";

const fixture = (name) => JSON.parse(readFileSync(new URL(`../../test/report/${name}.json`, import.meta.url), "utf8"));

test("money has cents below $1,000 and none from it", () => {
  assert.deepEqual([0, 10.233, 999.99, 999.996, 1000, 1234567.8].map(usd),
    ["$0.00", "$10.23", "$999.99", "$1,000", "$1,000", "$1,234,568"]);
});

test("counts have their thousands marked", () => {
  assert.deepEqual([1, 2337].map((n) => plural(n, "run")), ["1 run", "2,337 runs"]);
});

test("shares are whole, and a small one still shows", () => {
  assert.deepEqual([0, 0.0045, 0.678, 1].map(percent), ["0%", "<1%", "68%", "100%"]);
});

test("roles and models read as names", () => {
  assert.deepEqual(["tester-fixer", "rules-tester"].map(roleName), ["Tester-fixer", "Rules tester"]);
  assert.deepEqual(["claude-opus-5-6", "gpt-6.2-sol"].map(modelName), ["Claude Opus 5.6", "GPT-6.2 Sol"]);
});

test("the period before is twice the days less the days", () => {
  const costs = readCosts(fixture("1"), fixture("2"));
  assert.equal(usd(costs.perLanding), "$10.23");
  assert.equal(usd(costs.before.perLanding), "$13.32");
  assert.equal(usd(costs.change.amount), "$3.08");
  assert.equal(costs.before.landed, 19);
  assert.deepEqual(costs.kinds.map((k) => percent(k.share)), ["68%", "17%", "14%", "<1%"]);
  assert.equal(costs.roles[0].name, "Planner");
  assert.ok(costs.orders.every((o, i) => !i || o.cost <= costs.orders[i - 1].cost));
});

test("a period with no priced run has no figure and no comparison", () => {
  const costs = readCosts(fixture("empty-1"), fixture("empty-2"));
  assert.equal(costs.priced, 0);
  assert.equal(costs.perLanding, null);
  assert.equal(costs.change, null);
  assert.equal(costs.wrongLifetime, null);
});

test("wrong-lifetime writes show only where the report has them", () => {
  assert.equal(readCosts(fixture("1"), fixture("2")).wrongLifetime, null);
  assert.deepEqual(readCosts(fixture("7"), fixture("14")).wrongLifetime, { runs: 15, roles: ["Reviewer", "Implementer"] });
});

test("rework is one sentence, and nothing without its runs or its price", () => {
  assert.equal(reworkLine(readCosts(fixture("1"), fixture("2"))), "Rework took $103.85 of this period, 21%.");
  for (const rework of [undefined, { runs: 0, listPriceUsd: null }, { runs: 2, listPriceUsd: null }]) {
    const report = fixture("1");
    report.usage.window.rework = rework;
    assert.equal(reworkLine(readCosts(report, fixture("2"))), "");
  }
});

test("a report without usage is refused", () => {
  assert.throws(() => readCosts({ overall: {} }, { overall: {} }));
});

test("a settled order is found by its id or its feature's", () => {
  const project = { orders: [{ order: "a/land", title: "Finish it" }], features: [{ feature: "f1", order: "a/land", title: "Pause" }] };
  assert.equal(rosterOrder(project, "f1").title, "Pause");
  assert.equal(rosterOrder(project, "a/land").title, "Finish it");
  assert.equal(rosterOrder(project, "a/other").title, null);
});
