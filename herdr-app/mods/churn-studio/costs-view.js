// The Costs page: what `churn report` says a period of a project cost, and the figure of it on the overview.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, setShared, shared, terminals, theme } from "herdr";
import * as C from "./controls.js";
import { beforeName, counted, duration, orderLabel, percent, periodName, PERIODS, plural, readCosts, readTiming, reworkLine, usd } from "./costs.js";
import { COSTS, OPEN } from "./native.js";
import { callChurn } from "./project.js";
import { badge, card, COLUMNS, emptyState, icon, path, pill, press, text, tint } from "./ui.js";
import { details } from "./work-view.js";

// A report reads every record of the project, so one that is younger than this is shown again.
const FRESH = 5 * 60_000;
// Narrower than this, a role takes two lines and the legend of the kinds is a list.
const TABLE = 560;
// Narrower than this, the parts of the headline stack.
const STACK = 700;
// From this width the models and the waste stand beside the roles.
const SPLIT = 940;
const ORDERS_SHOWN = 8;
// In the wide frame the list stands beside the roles and the models, and has room for more.
const ORDERS_SHOWN_WIDE = 12;

export const openCosts = () => {
  setShared(OPEN, false);
  setShared(COSTS, { days: 1 });
};

const keyOf = (repo, days) => `${days} ${repo}`;

export function loadCosts(view, cx, repo, days, again = false) {
  const key = keyOf(repo, days);
  const entry = view.reports.get(key);
  if (entry?.loading || (!again && entry && Date.now() - entry.at < FRESH)) return;
  view.reports.set(key, { ...entry, loading: true });
  cx.spawn(async (cx) => {
    try {
      const [report, doubled] = await Promise.all([days, days * 2].map(async (n) => {
        const args = ["report", "--repo", repo, "--days", `${n}`, "--json"];
        return JSON.parse((await callChurn(exec, args, { timeout: 60_000 })).stdout);
      }));
      view.reports.set(key, { costs: readCosts(report, doubled), at: Date.now() });
    } catch {
      view.reports.set(key, { failed: true, at: Date.now() });
    }
    cx.notify();
  });
  cx.notify();
}

// Why one order cost what it did. An answer is kept while the view lives, as a finished order does not change.
export function loadTiming(view, cx, id) {
  if (view.timings.has(id)) return;
  view.timings.set(id, {});
  cx.spawn(async (cx) => {
    try {
      const { stdout } = await callChurn(exec, ["timing", id, "--json"], { timeout: 9000 });
      view.timings.set(id, { cost: readTiming(JSON.parse(stdout)) });
    } catch {
      view.timings.set(id, { failed: true });
    }
    cx.notify();
  });
  cx.notify();
}

// The one figure of the overview, over the last day. It opens the page.
export function costsFigure(view, t, project, short) {
  const costs = view.reports.get(keyOf(project.repo, 1))?.costs;
  const figure = costs && costs.perLanding !== null ? usd(costs.perLanding) : null;
  const words = figure ? (short ? "a landed order" : "a landed order, last day") : "Costs";
  return press("costs-open", figure ? `Costs: ${figure} for each landed order in the last day` : "Costs", (_e, cx) => {
    openCosts();
    cx.notify();
  })
    .h(26).pl(8).pr(6).gap(6).rounded(7).border(1).border_color(t.border).bg(t.surface)
    .hover((s) => s.bg(t.hover))
    .child(icon("coins", 13, t.muted))
    .when(Boolean(figure), (el) => el.child(text(figure, 12.5).font_bold()))
    .child(text(words, 12, t.muted).font_medium())
    .child(icon("chevron-right", 13, t.muted));
}

const heading = (t, title, note) =>
  h_flex().flex_none().gap(8).items_center()
    .child(text(title, 13.5).font_semibold())
    .child(div().flex_1())
    .when(Boolean(note), (el) => el.child(text(note, 12, t.muted)));

const panel = (t) => card(t).flex().flex_col().flex_none().p(16).gap(12);

// A part of a whole as a thin bar.
const meter = (t, share, color, height = 4) =>
  h_flex().flex_none().w_full().h(height).rounded(height / 2).overflow_hidden().bg(t.raised)
    .child(div().h_full().flex_basis(0).flex_grow(share).bg(color))
    .child(div().flex_basis(0).flex_grow(1 - share));

// Spend that went up is worse, and down is better. The words and the mark say it without the color.
function changeLine(t, costs, days) {
  if (!costs.change) {
    return text(costs.compared ? `The cost in ${beforeName(days)} is not known` : `Nothing to compare in ${beforeName(days)}`,
      12.5, t.muted);
  }
  const { amount, part } = costs.change;
  const color = amount > 0 ? t.ansi1 : amount < 0 ? t.done : t.muted;
  const said = amount ? `${usd(amount)} ${amount > 0 ? "more" : "less"}, ${percent(part)}` : "No change";
  return h_flex().flex_none().gap(8).items_center().flex_wrap()
    .child(pill(said, color, amount ? (amount > 0 ? "chevron-up" : "chevron-down") : null))
    .child(text(`than ${beforeName(days)}`, 12.5, t.muted));
}

// One line each: a value is cut before it wraps.
const oneLine = (value, size) => div().w_full().min_w(0).truncate().text_size(size).child(value);

function stat(t, label, value, was) {
  const known = value !== null;
  return v_flex().flex_1().min_w(0).gap(2)
    .child(oneLine(label, 12).text_color(t.muted).font_medium())
    .child(h_flex().w_full().h(30).items_center()
      .child(oneLine(known ? value : "Not known", known ? 22 : 15).font_bold()))
    .when(Boolean(was), (el) => el.child(oneLine(was, 12).text_color(t.muted)));
}

// The big figure, or why there is none.
function figure(t, costs, days) {
  const words = (value) => div().flex_none().whitespace_normal().text_size(26).font_bold().line_height(1.2).child(value);
  if (costs.perLanding !== null) {
    return [text(usd(costs.perLanding), 44).font_bold().line_height(1.1), changeLine(t, costs, days)];
  }
  if (costs.landed !== null) return [words("No landed order"), changeLine(t, costs, days)];
  const orders = costs.undated ? plural(costs.undated, "finished order") : "Some finished orders";
  return [
    words("Not known for this period"),
    div().flex_none().whitespace_normal().line_height(1.4).text_size(12.5).text_color(t.muted)
      .child(`${orders} ${costs.undated === 1 ? "has" : "have"} no recorded landing date.`),
  ];
}

const unpricedPill = (t, costs) =>
  pill(`${counted(costs.unpriced)} of ${plural(costs.runs, "run")} unpriced`, t.blocked, "alert");

function headline(t, costs, days, narrow) {
  const before = costs.before;
  const was = (value) => (value === null ? "" : `was ${value}`);
  const main = v_flex().flex_none().gap(8)
    .child(h_flex().gap(8).items_center()
      .child(text("Cost for each landed order", 13, t.muted).font_semibold())
      .when(costs.unpriced > 0 && !narrow, (el) => el.child(unpricedPill(t, costs))))
    .children(figure(t, costs, days))
    .when(costs.unpriced > 0 && narrow, (el) => el.child(h_flex().child(unpricedPill(t, costs))));
  const stats = h_flex().gap(16).items_start()
    .child(stat(t, "List price", usd(costs.total), was(before.total === null ? null : usd(before.total))))
    .child(stat(t, "Orders landed", costs.landed === null ? null : counted(costs.landed),
      was(!costs.compared || before.landed === null ? null : counted(before.landed))))
    .child(stat(t, "Runs", counted(costs.runs), ""));
  const box = card(t).flex().flex_none().p(20).border_color(t.input);
  if (narrow) return box.flex_col().p(16).gap(16).child(main).child(stats.pt(12).border_t(1).border_color(t.border));
  return box.gap(24).items_center().child(main.flex_1().min_w(0))
    .child(stats.flex_none().w(340).pl(24).border_l(1).border_color(t.border));
}

const kindColors = (t) => ({ cacheCreation: t.accent, output: t.working, cacheRead: t.done, input: t.muted });

const swatch = (color) => div().flex_none().size(10).rounded(3).bg(color);

// One bar split by kind of token.
const kindBar = (t, parts, height) =>
  h_flex().flex_none().w_full().h(height).gap(2).rounded(6).overflow_hidden()
    .children(parts.filter((k) => k.value > 0)
      .map((k) => div().h_full().flex_basis(0).flex_grow(k.share * 100).min_w(4).bg(kindColors(t)[k.key])));

function kinds(t, costs, narrow) {
  const colors = kindColors(t);
  const bar = kindBar(t, costs.kinds, 20);
  const legend = narrow
    ? v_flex().flex_none().gap(10).children(costs.kinds.map((k) => h_flex().gap(8).items_center()
      .child(swatch(colors[k.key]))
      .child(div().flex_1().min_w(0).truncate().text_size(13).child(k.label))
      .child(text(usd(k.value), 13).font_bold())
      .child(h_flex().flex_none().w(36).justify_end().child(text(percent(k.share), 12, t.muted)))))
    : h_flex().flex_none().gap(12).children(costs.kinds.map((k) => v_flex().flex_1().min_w(0).gap(4)
      .child(h_flex().gap(6).items_center()
        .child(swatch(colors[k.key]))
        .child(text(k.label, 12, t.muted).font_medium().min_w(0).truncate().flex_shrink(1)))
      .child(h_flex().gap(8).items_center()
        .child(text(usd(k.value), 18).font_bold())
        .child(text(percent(k.share), 13, t.muted).font_semibold()))));
  return panel(t).child(heading(t, "Where the money goes", "By kind of token")).child(bar).child(legend);
}

const right = (width, child) => h_flex().flex_none().w(width).justify_end().child(child);

// Against the period before, in the muted color: a role that spends more may also have landed more.
function roleChange(t, role) {
  const change = role.change;
  if (!change) return text("New", 12, t.muted);
  if (!change.amount) return text("Same", 12, t.muted);
  return h_flex().flex_none().gap(3).items_center()
    .child(icon(change.amount > 0 ? "chevron-up" : "chevron-down", 12, t.muted))
    .child(text(usd(change.amount), 12, t.muted));
}

function roles(t, costs, days, compact) {
  const since = costs.compared ? `Change since ${beforeName(days)}` : "";
  const top = Math.max(...costs.roles.map((r) => r.share), 0);
  const bar = (role) => meter(t, top ? role.share / top : 0, t.accent, 6);
  const perRun = (role) => (role.perRun === null ? "No price" : usd(role.perRun));
  const row = () => v_flex().flex_none().border_t(1).border_color(t.border);
  if (compact) {
    return panel(t).gap(0).child(heading(t, "By role", since).pb(10))
      .children(costs.roles.map((role) => row().py(10).gap(6)
        .child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().child(role.name))
          .child(text(percent(role.share), 12, t.muted))
          .child(right(70, text(usd(role.total), 13).font_bold())))
        .child(bar(role))
        .child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted)
            .child(`${plural(role.runs, "run")}, ${perRun(role)} each`))
          .when(costs.compared, (el) => el.child(roleChange(t, role))))));
  }
  const name = (value) => text(value, 11.5, t.muted).font_medium();
  const line = (cells) => h_flex().gap(10).items_center()
    .child(div().flex_none().w(96).min_w(0).child(cells[0]))
    .child(div().flex_1().min_w(24).child(cells[1]))
    .child(right(68, cells[2]))
    .child(right(34, cells[3]))
    .child(right(34, cells[4]))
    .child(right(56, cells[5]))
    .when(costs.compared, (el) => el.child(right(68, cells[6])));
  return panel(t).gap(0).child(heading(t, "By role", since).pb(10))
    .child(line([name("Role"), div(), name("Total"), name("Share"), name("Runs"), name("Per run"), name("Change")]).pb(6))
    .children(costs.roles.map((role) => row().h(36).justify_center().child(line([
      div().truncate().text_size(13).font_medium().child(role.name),
      bar(role),
      text(usd(role.total), 13).font_bold(),
      text(percent(role.share), 12, t.muted),
      text(counted(role.runs), 12, t.muted),
      text(perRun(role), 12, t.muted),
      roleChange(t, role),
    ]))));
}

function models(t, costs) {
  return panel(t).child(heading(t, "By model"))
    .children(costs.models.map((model) => v_flex().flex_none().gap(6)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().child(model.name))
        .child(text(usd(model.total), 13).font_bold())
        .child(right(36, text(percent(model.share), 12, t.muted))))
      .child(meter(t, model.share, t.working))));
}

function waste(t, costs) {
  const { failed, wrongLifetime } = costs;
  const figure = (value, words) => h_flex().flex_none().gap(10).items_center()
    .child(text(value, 22).font_bold())
    .child(div().flex_1().min_w(0).whitespace_normal().line_height(1.4).text_size(12.5).text_color(t.muted).child(words));
  const unpriced = failed.unpriced ? ` ${failed.unpriced} of them ${failed.unpriced === 1 ? "has" : "have"} no price.` : "";
  return panel(t).child(heading(t, "Waste"))
    .child(figure(failed.cost === null ? "No price" : usd(failed.cost), failed.runs
      ? `on ${plural(failed.runs, "failed attempt")}, ${percent(failed.share)} of the total.${unpriced}`
      : "No attempt failed in this period."))
    .when(Boolean(wrongLifetime), (el) => el.child(figure(`${wrongLifetime.runs}`, wrongLifetime.runs
      ? `runs wrote the cache with the wrong lifetime: ${wrongLifetime.roles.join(", ")}.`
      : "runs wrote the cache with the wrong lifetime."))
      .gap(10));
}

const orderPanel = (t) => div().flex().flex_col().flex_none().mx(14).mt(14).p(14).gap(12).rounded(9).border(1)
  .border_color(t.border).bg(t.canvas);

// The top of an opened order: why it cost what it did. `width`: that of the list.
function orderCost(view, t, id, width) {
  const entry = view.timings.get(id);
  if (entry?.failed) {
    return div().flex_none().px(14).pt(14).whitespace_normal().text_size(12.5).text_color(t.muted)
      .child("The cost detail of this order could not be read.");
  }
  const narrow = width < TABLE;
  const cost = entry?.cost;
  if (!cost) {
    return orderPanel(t)
      .child(h_flex().gap(8).items_center()
        .child(icon("loader", 14, t.working))
        .child(text("Reading what this order cost…", 12.5, t.muted)))
      .child(block(t, "100%", 10))
      .child(block(t, "60%", 34))
      .child(block(t, "40%", 60));
  }
  const small = (label, value) => v_flex().flex_none().gap(2)
    .child(text(label, 11.5, t.muted).font_medium())
    .child(text(value, 15).font_bold());
  const stats = h_flex().flex_none().gap(narrow ? 18 : 28).items_start().flex_wrap()
    .child(small("Time on floor", duration(cost.floorMinutes)))
    .child(small("Changed lines", cost.changedLines === null ? "Not known" : counted(cost.changedLines)))
    .when(cost.perLine !== null, (el) => el.child(small("Per changed line", usd(cost.perLine))))
    .child(small("Runs", counted(cost.runs)));
  const total = h_flex().flex_none().gap(8).items_center()
    .child(text(cost.total === null ? "No price" : usd(cost.total), 22).font_bold())
    .child(text("for this order", 12, t.muted));
  const colors = kindColors(t);
  const amount = (k) => text(usd(k.value), 13).font_bold();
  const share = (k) => text(percent(k.share), 12, t.muted);
  const legend = narrow
    ? v_flex().flex_none().gap(6).children(cost.kinds.map((k) => h_flex().gap(8).items_center()
      .child(swatch(colors[k.key]))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(k.label))
      .child(amount(k))
      .child(right(36, share(k)))))
    : h_flex().flex_none().gap(12).children(cost.kinds.map((k) => v_flex().flex_1().min_w(0).gap(2)
      .child(h_flex().gap(6).items_center()
        .child(swatch(colors[k.key]))
        .child(div().min_w(0).truncate().text_size(12).text_color(t.muted).child(k.label)))
      .child(h_flex().gap(6).items_center().child(amount(k)).child(share(k)))));
  const priced = cost.roles.some((role) => role.cost !== null);
  // More than one run is work that came back, so it stands out by its weight.
  const roleRow = (role) => h_flex().flex_none().h(24).gap(12).items_center()
    .child(div().flex_none().w(112).truncate().text_size(12.5).font_medium().child(role.name))
    .child(right(56, role.runs > 1
      ? text(plural(role.runs, "run"), 13).font_bold()
      : text(plural(role.runs, "run"), 12.5, t.muted)))
    .child(right(84, text(duration(role.minutes), 12.5, t.muted)))
    .when(priced, (el) => el.child(right(64, text(role.cost === null ? "" : usd(role.cost), 12.5).font_semibold())));
  const note = (words) => div().flex_none().whitespace_normal().line_height(1.4).text_size(12).text_color(t.muted)
    .child(words);
  const notes = [
    cost.otherRuns > 0 && `${plural(cost.otherRuns, "more run")}, such as those of the curator or foreman, ${cost.otherRuns === 1 ? "is" : "are"} in no row above.`,
    cost.unpriced > 0 && `${counted(cost.unpriced)} of ${plural(cost.runs, "run")} ${cost.unpriced === 1 ? "has" : "have"} no price.`,
  ].filter(Boolean);
  const top = narrow
    ? v_flex().flex_none().gap(10).child(total).child(stats)
    : h_flex().flex_none().gap(16).items_center().child(total).child(div().flex_1()).child(stats);
  return orderPanel(t)
    .child(top)
    .child(kindBar(t, cost.kinds, 10))
    .child(legend)
    .child(v_flex().flex_none().pt(8).border_t(1).border_color(t.border).children(cost.roles.map(roleRow)))
    .when(notes.length > 0, (el) => el.child(v_flex().flex_none().gap(2).children(notes.map(note))));
}

// Opens the order under its row, as the work list does, or closes it.
function toggleOrder(view, cx, id) {
  const { days, open } = shared(COSTS);
  setShared(COSTS, { days, open: open === id ? null : id });
  if (open !== id) {
    // Opening again asks again after a failure.
    if (view.timings.get(id)?.failed) view.timings.delete(id);
    loadTiming(view, cx, id);
  }
  cx.notify();
}

// The wide frame has two halves; below it the list has the whole width.
function orders(view, t, project, costs, width, cx) {
  const wide = width >= COLUMNS - 40;
  const limit = wide ? ORDERS_SHOWN_WIDE : ORDERS_SHOWN;
  const shown = view.allCostOrders ? costs.orders : costs.orders.slice(0, limit);
  const listWidth = wide ? (width - 12) / 2 : width;
  const roomy = listWidth >= 640;
  const live = new Set(terminals().map((terminal) => terminal.address));
  const rows = shown.map((settled) => {
    const { order, name, titled } = orderLabel(project, settled);
    const open = Boolean(order) && shared(COSTS).open === settled.id;
    const state = settled.landed ? "Landed" : "Cancelled";
    const price = settled.cost === null ? "No price" : usd(settled.cost);
    const color = settled.landed ? t.done : t.muted;
    // Only an order of the roster can be shown, so only its row takes a press.
    const line = order
      ? press(`cost-order-${settled.id}`, `${name}, ${state}, ${price}, ${open ? "hide" : "show"} details`,
        (_e, cx) => toggleOrder(view, cx, settled.id))
        .hover((s) => s.bg(open ? t.selected : t.hover))
      : h_flex();
    const title = div().min_w(0).truncate().text_size(13).font_medium().child(name);
    if (!titled) title.text_color(t.muted);
    line.flex_none().w_full().h(roomy ? 38 : 51).px(16).gap(12).items_center()
      .when(open, (el) => el.bg(t.selected))
      .child(icon(settled.landed ? "check-circle" : "x-circle", 15, color))
      .child(roomy
        ? div().flex_1().min_w(0).child(title)
        : v_flex().flex_1().min_w(0).gap(2).child(title)
          .child(text(`${state}, ${plural(settled.runs, "run")}`, 12, t.muted)))
      .when(roomy, (el) => el
        .child(h_flex().flex_none().w(84).child(pill(state, color)))
        .child(right(58, text(plural(settled.runs, "run"), 12, t.muted))))
      .child(right(64, text(price, 13).font_bold()))
      .child(div().flex_none().w(14)
        .when(Boolean(order), (el) => el.child(icon(open ? "chevron-down" : "chevron-right", 14, t.muted))));
    return v_flex().flex_none().border_t(1).border_color(t.border).child(line)
      .when(open, (el) => el
        .child(orderCost(view, t, settled.id, listWidth))
        .child(details(view, t, project, order, `${project.repo} ${order.order}`, live, null, cx, listWidth).border_t(0)));
  });
  const left = costs.orders.length - shown.length;
  return card(t).flex().flex_col().flex_none().overflow_hidden()
    .child(h_flex().flex_none().px(16).py(14).gap(8).items_center().flex_wrap()
      .child(text("Orders finished in this period", 13.5).font_semibold())
      .child(badge(costs.orders.length, t.muted, t.raised))
      .child(div().flex_1())
      .child(text("By lifetime cost", 12, t.muted)))
    .children(rows)
    .when(!costs.orders.length, (el) => el.child(div().flex_none().px(16).pb(14).text_size(13).text_color(t.muted)
      .child("No order was finished in this period.")))
    .when(left > 0, (el) => el.child(press("cost-orders-more", `Show ${left} more orders`, (_e, cx) => {
      view.allCostOrders = true;
      cx.notify();
    })
      .w_full().h(37).px(16).border_t(1).border_color(t.border).hover((s) => s.bg(t.hover))
      .child(text(`Show ${left} more`, 12, t.muted).font_semibold())));
}

// The quiet lines under the page.
function footer(t, costs) {
  const priced = !costs.runs
    ? ""
    : !costs.unpriced
      ? " Every run in this period has a price."
      : ` ${counted(costs.unpriced)} of ${plural(costs.runs, "run")} in this period ${costs.unpriced === 1 ? "has" : "have"} no price.`;
  const line = (name, words) => h_flex().flex_none().gap(8).items_start()
    .child(div().flex_none().pt(2).w(13).when(Boolean(name), (el) => el.child(icon(name, 13, t.muted))))
    .child(div().flex_1().min_w(0).whitespace_normal().line_height(1.4).text_size(12).text_color(t.muted).child(words));
  const rework = reworkLine(costs);
  return v_flex().flex_none().px(4).gap(4)
    .child(line("help", `Figures are API list-price equivalents, not a bill.${priced}`))
    .when(Boolean(rework), (el) => el.child(line(null, rework)));
}

// Where the parts of the page stand at each width, for the page and for its placeholders.
function arrange(width, { headline, kinds, roles, models, waste, list }) {
  const column = (...parts) => v_flex().flex_1().flex_basis(0).min_w(0).gap(12).children(parts);
  const row = () => h_flex().flex_none().gap(12).items_start();
  // `width` is the panel's less its sides.
  if (width >= COLUMNS - 40) {
    return [
      row().items_stretch().child(column(headline.flex_grow(1))).child(column(kinds.flex_grow(1))),
      row().child(column(roles, models)).child(column(list, waste)),
    ];
  }
  if (width >= SPLIT) {
    return [
      headline,
      kinds,
      row().child(v_flex().flex_1().min_w(0).child(roles)).child(v_flex().flex_none().w(300).gap(12).children([models, waste])),
      list,
    ];
  }
  return [headline, kinds, roles, models, waste, list];
}

// A block where a figure or a row will be.
const block = (t, width, height) => div().flex_none().w(width).h(height).rounded(6).bg(t.raised);

// The page without its figures, while its report runs: the same cards, with the same headings.
function placeholders(t, days, width) {
  const narrow = width < TABLE;
  const stacked = width < COLUMNS - 40 && width < STACK;
  const rows = (count) => Array.from({ length: count }, () => h_flex().flex_none().h(23).gap(12).items_center()
    .child(block(t, 84, 12))
    .child(div().flex_1().min_w(0).child(block(t, "100%", 6)))
    .child(block(t, 56, 12)));
  const main = v_flex().flex_none().gap(8)
    .child(text("Cost for each landed order", 13, t.muted).font_semibold())
    .child(block(t, 180, 48))
    .child(h_flex().gap(8).items_center()
      .child(icon("loader", 14, t.working))
      .child(text(`Working out the costs of the last ${days === 1 ? "day" : periodName(days)}…`, 12.5, t.muted)));
  const stats = h_flex().gap(16).items_start().children(["List price", "Orders landed", "Runs"].map((label) =>
    v_flex().flex_1().min_w(0).gap(8).child(text(label, 12, t.muted).font_medium()).child(block(t, 72, 24))
      .child(block(t, 56, 12))));
  const headline = card(t).flex().flex_none().p(narrow ? 16 : 20).border_color(t.input);
  if (stacked) headline.flex_col().gap(16).child(main).child(stats.pt(12).border_t(1).border_color(t.border));
  else {
    headline.gap(24).items_center().child(main.flex_1().min_w(0))
      .child(stats.flex_none().w(340).pl(24).border_l(1).border_color(t.border));
  }
  return arrange(width, {
    headline,
    kinds: panel(t).child(heading(t, "Where the money goes")).child(block(t, "100%", 20))
      .child(h_flex().flex_none().gap(12).children([0, 1, 2, 3].map(() =>
        v_flex().flex_1().min_w(0).gap(8).child(block(t, "70%", 12)).child(block(t, "50%", 20))))),
    roles: panel(t).child(heading(t, "By role")).children(rows(9)),
    models: panel(t).child(heading(t, "By model")).children(rows(4)),
    waste: panel(t).child(heading(t, "Waste")).child(block(t, 120, 26)),
    list: panel(t).child(heading(t, "Orders finished in this period")).children(rows(width >= COLUMNS - 40 ? 12 : 5)),
  });
}

function body(view, t, project, days, width, cx) {
  const entry = view.reports.get(keyOf(project.repo, days));
  const costs = entry?.costs;
  if (!costs && !entry?.failed) return placeholders(t, days, width);
  const state = (more) => [card(t).flex().flex_col().flex_none().py(48).child(emptyState(t, more))];
  if (!costs) {
    return state({
      id: "costs-failed",
      mark: "alert",
      tone: t.ansi1,
      title: "Can't show the costs",
      line: "The costs didn't load. If Churn on this computer is old, update it. Then try again.",
      buttons: [{ id: "costs-retry", label: "Try again", icon: "refresh", action: (cx) => loadCosts(view, cx, project.repo, days, true) }],
    });
  }
  if (!costs.priced) {
    const longer = PERIODS.find((n) => n > days);
    return [...state({
      id: "costs-none",
      mark: "coins",
      title: days === 1 ? "No costs in the last day" : `No costs in the last ${periodName(days)}`,
      line: `${costs.runs ? "No run that ended in this period has a price." : "No run ended in this period."}${longer
        ? " Choose a longer one." : ""}`,
      buttons: longer ? [{ id: "costs-longer", label: `Show ${periodName(longer)}`, action: (cx) => setPeriod(view, cx, longer) }] : [],
    }), footer(t, costs)];
  }
  const narrow = width < TABLE;
  return [
    ...arrange(width, {
      headline: headline(t, costs, days, width < COLUMNS - 40 && width < STACK),
      kinds: kinds(t, costs, narrow),
      roles: roles(t, costs, days, narrow),
      models: models(t, costs),
      waste: waste(t, costs),
      list: orders(view, t, project, costs, width, cx),
    }),
    footer(t, costs),
  ];
}

function setPeriod(view, cx, days) {
  view.allCostOrders = false;
  setShared(COSTS, { days });
  const repo = shared("churn.studio.view")?.project;
  loadCosts(view, cx, repo, days);
  cx.notify();
}

// `width`: that of the panel's content. `project`: the one shown, or undefined over all of them.
export function costsPage(view, project, width, cx) {
  const t = theme();
  const { days } = shared(COSTS);
  const narrow = width < TABLE;
  const close = (cx) => {
    setShared(COSTS, null);
    cx.notify();
  };
  const periods = project && C.segmented(t, "costs-period", PERIODS.map((n) => [n, periodName(n)]), days,
    (next, cx) => setPeriod(view, cx, next));
  const head = h_flex().flex_none().h(34).gap(10).items_center()
    .child(C.icon(t, "costs-back", path("arrow-left"), "Back to the factory (Esc)", close))
    .child(text("Costs", 18).font_bold())
    .when(Boolean(project), (el) => el.child(h_flex().h(22).px(8).rounded(6).items_center().min_w(0).bg(t.raised)
      .border(1).border_color(t.border)
      .child(text(project.label, 12, t.muted).font_semibold().min_w(0).truncate())))
    .child(div().flex_1())
    .when(Boolean(project && view.reports.get(keyOf(project.repo, days))?.loading && view.reports.get(keyOf(project.repo, days))?.costs),
      (el) => el.child(icon("loader", 14, t.muted)))
    .when(Boolean(periods) && !narrow, (el) => el.child(periods))
    .when(Boolean(project), (el) => el.child(C.icon(t, "costs-refresh", path("refresh"), "Read the costs again",
      (cx) => loadCosts(view, cx, project.repo, days, true))));
  if (!project) {
    return [head, card(t).flex().flex_col().flex_none().py(48).child(emptyState(t, {
      id: "costs-no-project",
      mark: "folder",
      title: "Costs are for one project",
      line: "Choose a project in the switcher at the top to see what it cost.",
      link: { id: "costs-overview", label: "Back to the factory", action: (_e, cx) => close(cx) },
    }))];
  }
  return [head, ...(narrow ? [h_flex().flex_none().child(periods)] : []), ...body(view, t, project, days, width, cx)];
}
