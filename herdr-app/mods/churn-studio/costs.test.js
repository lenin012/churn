import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { duration, modelName, percent, plural, readCosts, readTiming, orderLabel, reworkLine, roleName, usd } from "./costs.js";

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

test("the period before is read from the report", () => {
  const costs = readCosts(fixture("1"));
  assert.equal(usd(costs.perLanding), "$10.23");
  assert.equal(usd(costs.before.perLanding), "$13.32");
  assert.equal(usd(costs.change.amount), "$3.08");
  assert.equal(costs.before.landed, 19);
  assert.deepEqual(costs.kinds.map((k) => percent(k.share)), ["68%", "17%", "14%", "<1%"]);
  assert.equal(costs.roles[0].name, "Planner");
  assert.ok(costs.orders.every((o, i) => !i || o.cost <= costs.orders[i - 1].cost));
});

test("a period with no priced run has no figure and no comparison", () => {
  const costs = readCosts(fixture("empty-1"));
  assert.equal(costs.priced, 0);
  assert.equal(costs.perLanding, null);
  assert.equal(costs.change, null);
  assert.equal(costs.wrongLifetime, null);
});

test("wrong-lifetime writes show only where the report has them", () => {
  assert.equal(readCosts(fixture("1")).wrongLifetime, null);
  assert.deepEqual(readCosts(fixture("7")).wrongLifetime, { runs: 15, roles: ["Reviewer", "Implementer"] });
});

test("rework is one sentence, and nothing without its runs or its price", () => {
  assert.equal(reworkLine(readCosts(fixture("1"))), "Rework took $103.85 of this period, 21%.");
  for (const rework of [undefined, { runs: 0, listPriceUsd: null }, { runs: 2, listPriceUsd: null }]) {
    const report = fixture("1");
    report.usage.window.rework = rework;
    assert.equal(reworkLine(readCosts(report)), "");
  }
});

test("a report without usage is refused", () => {
  assert.throws(() => readCosts({ overall: {} }));
});

test("a report without the period before is refused", () => {
  const report = fixture("1");
  delete report.previous;
  assert.throws(() => readCosts(report), /the report has no usage/);
});

test("a settled order takes its title from the report, then the roster", () => {
  const project = { orders: [{ order: "a/land", title: "Finish it" }], features: [{ feature: "f1", order: "a/land", title: "Pause" }] };
  assert.equal(orderLabel(project, { id: "f1", orderId: "a/land" }).name, "Pause");
  assert.equal(orderLabel(project, { id: "f1", orderId: "a/land" }).order.order, "a/land");
  assert.equal(orderLabel(project, { id: "a/land", orderId: "a/land" }).name, "Finish it");
  assert.equal(orderLabel(project, { id: "a/land", orderId: "a/land", title: "As reported" }).name, "As reported");
});

test("a settled order with no title has a readable name, and no order to open", () => {
  const project = { orders: [] };
  assert.deepEqual(orderLabel(project, { id: "89520d71-1f7b-4432-83d0-ddead1a9d1d7", orderId: "churn/a-land" }),
    { order: null, name: "Feature 89520d71", titled: false });
  assert.equal(orderLabel(project, { id: "churn/add-a-worked-web-ui-lane", orderId: "churn/add-a-worked-web-ui-lane" }).name, "Add a worked web ui lane");
});

// The 7-day fixture is as the real report of 7 days was: no landed count, nothing before, and ids with no title.
test("a landed count that is not known is not none", () => {
  const costs = readCosts(fixture("7"));
  assert.equal(costs.landed, null);
  assert.equal(costs.undated, 53);
  assert.equal(costs.perLanding, null);
});

test("a period with nothing priced before it is not compared", () => {
  const costs = readCosts(fixture("7"));
  assert.equal(costs.compared, false);
  assert.equal(costs.change, null);
  assert.ok(costs.roles.every((role) => role.change === null));
  assert.equal(readCosts(fixture("1")).compared, true);
});

test("the 7-day fixture has orders of each kind of name", () => {
  const names = readCosts(fixture("7")).orders.map((o) => orderLabel({ orders: [] }, o).name);
  assert.ok(names.includes("Feature 89520d71"));
  assert.ok(names.includes("Add a read only production report"));
});

const timing = () => JSON.parse(readFileSync(new URL("../../test/timing.json", import.meta.url), "utf8"));

test("a length of time reads in the units that fit it", () => {
  assert.deepEqual([0, 0.5, 9, 42.4, 142, 4560].map(duration), ["0 min", "0.5 min", "9 min", "42 min", "2 h 22 min", "3 d 4 h"]);
});

test("an order's cost has its kinds, its roles and its cost for each changed line", () => {
  const cost = readTiming(timing());
  assert.equal(usd(cost.total), "$29.82");
  assert.deepEqual(cost.kinds.map((k) => percent(k.share)), ["58%", "21%", "15%", "6%"]);
  assert.equal(usd(cost.perLine), "$0.07");
  assert.deepEqual(cost.roles.map((r) => [r.name, r.runs, r.cost]),
    [["Planner", 1, null], ["Implementer", 4, null], ["Reviewer", 3, null], ["Tester-fixer", 2, null]]);
  assert.equal(cost.otherRuns, 8);
  assert.equal(cost.unpriced, 1);
});

test("an order with no known or no changed lines has no cost for each line", () => {
  for (const changedLines of [null, 0]) {
    const answer = timing();
    answer.timings[0].changedLines = changedLines;
    assert.equal(readTiming(answer).perLine, null);
  }
});

test("a role's dollars show once the data carries them", () => {
  const answer = timing();
  answer.timings[0].roles.planner.listPriceUsd = 1.5;
  assert.equal(readTiming(answer).roles[0].cost, 1.5);
});

test("an answer with no timing is refused, and a tiny amount is not nothing", () => {
  assert.throws(() => readTiming({ timings: [] }));
  assert.equal(usd(0.001), "<$0.01");
});
