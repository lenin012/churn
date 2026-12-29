// The Costs page: what `churn report` says a period of a project cost, and the figure of it on the overview.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, setShared, shared, theme } from "herdr";
import * as C from "./controls.js";
import { beforeName, counted, percent, periodName, PERIODS, plural, readCosts, rosterOrder, usd } from "./costs.js";
import { COSTS, OPEN } from "./native.js";
import { callChurn } from "./project.js";
import { badge, card, COLUMNS, emptyState, icon, MONO, path, pill, press, text, tint } from "./ui.js";

// A report reads every record of the project, so one that is younger than this is shown again.
const FRESH = 5 * 60_000;
// Narrower than this, a role takes two lines and the legend of the kinds is a list.
const TABLE = 560;
// Narrower than this, the parts of the headline stack.
const STACK = 700;
// From this width the models and the waste stand beside the roles.
const SPLIT = 940;
const ORDERS_SHOWN = 8;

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
function changeLine(t, change, days) {
  if (!change) return text(`Nothing to compare in ${beforeName(days)}`, 12.5, t.muted);
  const { amount, part } = change;
  const color = amount > 0 ? t.ansi1 : amount < 0 ? t.done : t.muted;
  const said = amount ? `${usd(amount)} ${amount > 0 ? "more" : "less"}, ${percent(part)}` : "No change";
  return h_flex().flex_none().gap(8).items_center().flex_wrap()
    .child(pill(said, color, amount ? (amount > 0 ? "chevron-up" : "chevron-down") : null))
    .child(text(`than ${beforeName(days)}`, 12.5, t.muted));
}

function stat(t, label, value, was) {
  return v_flex().flex_1().min_w(0).gap(2)
    .child(text(label, 12, t.muted).font_medium())
    .child(text(value, 22).font_bold())
    .when(Boolean(was), (el) => el.child(text(was, 12, t.muted)));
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
    .child(text(costs.perLanding === null ? "No landed order" : usd(costs.perLanding), costs.perLanding === null ? 26 : 44)
      .font_bold().line_height(1.1))
    .child(changeLine(t, costs.change, days))
    .when(costs.unpriced > 0 && narrow, (el) => el.child(h_flex().child(unpricedPill(t, costs))));
  const stats = h_flex().gap(16).items_start()
    .child(stat(t, "List price", usd(costs.total), was(before.total === null ? null : usd(before.total))))
    .child(stat(t, "Orders landed", costs.landed === null ? "Unknown" : counted(costs.landed),
      was(before.landed === null ? null : counted(before.landed))))
    .child(stat(t, "Runs", counted(costs.runs), ""));
  const box = card(t).flex().flex_none().p(20).border_color(t.input);
  if (narrow) return box.flex_col().p(16).gap(16).child(main).child(stats.pt(12).border_t(1).border_color(t.border));
  return box.gap(24).items_center().child(main.flex_1().min_w(0))
    .child(stats.flex_none().w(340).pl(24).border_l(1).border_color(t.border));
}

const kindColors = (t) => ({ cacheCreation: t.accent, output: t.working, cacheRead: t.done, input: t.muted });

function kinds(t, costs, narrow) {
  const colors = kindColors(t);
  const swatch = (color) => div().flex_none().size(10).rounded(3).bg(color);
  const bar = h_flex().flex_none().w_full().h(20).gap(2).rounded(6).overflow_hidden()
    .children(costs.kinds.filter((k) => k.value > 0)
      .map((k) => div().h_full().flex_basis(0).flex_grow(k.share).min_w(4).bg(colors[k.key])));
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
  const top = Math.max(...costs.roles.map((r) => r.share), 0);
  const bar = (role) => meter(t, top ? role.share / top : 0, t.accent, 6);
  const perRun = (role) => (role.perRun === null ? "No price" : usd(role.perRun));
  const row = () => v_flex().flex_none().border_t(1).border_color(t.border);
  if (compact) {
    return panel(t).gap(0).child(heading(t, "By role", `Change since ${beforeName(days)}`).pb(10))
      .children(costs.roles.map((role) => row().py(10).gap(6)
        .child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().child(role.name))
          .child(text(percent(role.share), 12, t.muted))
          .child(right(70, text(usd(role.total), 13).font_bold())))
        .child(bar(role))
        .child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted)
            .child(`${plural(role.runs, "run")}, ${perRun(role)} each`))
          .child(roleChange(t, role)))));
  }
  const name = (value) => text(value, 11.5, t.muted).font_medium();
  const line = (cells) => h_flex().gap(10).items_center()
    .child(div().flex_none().w(96).min_w(0).child(cells[0]))
    .child(div().flex_1().min_w(24).child(cells[1]))
    .child(right(68, cells[2]))
    .child(right(34, cells[3]))
    .child(right(34, cells[4]))
    .child(right(56, cells[5]))
    .child(right(68, cells[6]));
  return panel(t).gap(0).child(heading(t, "By role", `Change since ${beforeName(days)}`).pb(10))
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

// Shows the order in the work list, opened, as a press on its row there does.
function showOrder(view, cx, project, order) {
  const state = shared("churn.studio.view") ?? {};
  setShared(COSTS, null);
  const group = order.state === "merged" ? "Completed" : order.state === "cancelled" ? "Cancelled" : null;
  view.change({
    filter: null,
    open: { ...state.open, [`${project.repo}\n${order.order}`]: true },
    groups: group ? { ...state.groups, [group]: true } : state.groups,
    more: group === "Completed" ? { ...state.more, Completed: true } : state.more,
  }, cx);
}

function orders(view, t, project, costs, width) {
  const all = view.allCostOrders;
  const shown = all ? costs.orders : costs.orders.slice(0, ORDERS_SHOWN);
  const roomy = width >= 640;
  const rows = shown.map((settled) => {
    const { order, title } = rosterOrder(project, settled.id);
    const state = settled.landed ? "Landed" : "Cancelled";
    const price = settled.cost === null ? "No price" : usd(settled.cost);
    const color = settled.landed ? t.done : t.muted;
    const line = order
      ? press(`cost-order-${settled.id}`, `${title ?? settled.id}, ${state}, ${price}`, (_e, cx) => showOrder(view, cx, project, order))
        .hover((s) => s.bg(t.hover))
      : h_flex();
    const name = div().min_w(0).truncate().text_size(13).font_medium()
      .child(title ?? settled.id);
    if (!title) name.font_family(MONO).text_color(t.muted);
    return line.flex_none().w_full().h(roomy ? 39 : 52).px(16).gap(12).items_center().border_t(1).border_color(t.border)
      .child(icon(settled.landed ? "check-circle" : "x-circle", 15, color))
      .child(roomy
        ? div().flex_1().min_w(0).child(name)
        : v_flex().flex_1().min_w(0).gap(2).child(name)
          .child(text(`${state}, ${plural(settled.runs, "run")}`, 12, t.muted)))
      .when(roomy, (el) => el
        .child(h_flex().flex_none().w(84).child(pill(state, color)))
        .child(right(58, text(plural(settled.runs, "run"), 12, t.muted))))
      .child(right(64, text(price, 13).font_bold()))
      .child(div().flex_none().w(14).when(Boolean(order), (el) => el.child(icon("chevron-right", 14, t.muted))));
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

function footer(t, costs) {
  const priced = !costs.runs
    ? ""
    : !costs.unpriced
      ? " Every run in this period has a price."
      : ` ${counted(costs.unpriced)} of ${plural(costs.runs, "run")} in this period ${costs.unpriced === 1 ? "has" : "have"} no price.`;
  return h_flex().flex_none().px(4).gap(8).items_start()
    .child(div().flex_none().pt(2).child(icon("help", 13, t.muted)))
    .child(div().flex_1().min_w(0).whitespace_normal().line_height(1.4).text_size(12).text_color(t.muted)
      .child(`Figures are API list-price equivalents, not a bill.${priced}`));
}

// The shape of the page, while its report runs.
function skeleton(t, days) {
  const block = (width, height) => div().flex_none().w(width).h(height).rounded(6).bg(t.raised);
  return [
    panel(t).p(20)
      .child(h_flex().gap(8).items_center()
        .child(icon("loader", 14, t.working))
        .child(text(`Reading the costs of the last ${days === 1 ? "day" : periodName(days)}…`, 13, t.muted).font_semibold()))
      .child(block(220, 44))
      .child(block(180, 20)),
    panel(t).child(block(160, 16)).child(block("100%", 20)).child(block("60%", 36)),
    panel(t).child(block(90, 16)).children([0, 1, 2, 3, 4].map(() => block("100%", 20))),
  ];
}

function body(view, t, project, days, width, cx) {
  const entry = view.reports.get(keyOf(project.repo, days));
  const costs = entry?.costs;
  if (!costs && !entry?.failed) return skeleton(t, days);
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
  const list = (at) => orders(view, t, project, costs, at);
  // `width` is the panel's less its sides.
  if (width >= COLUMNS - 40) {
    const column = (grow) => v_flex().flex_basis(0).flex_grow(grow).min_w(0).gap(12);
    return [
      h_flex().flex_none().gap(12).items_stretch()
        .child(column(1).child(headline(t, costs, days, false).flex_grow(1)))
        .child(column(1).child(kinds(t, costs, false).flex_grow(1))),
      h_flex().flex_none().gap(12).items_stretch()
        .child(column(11).child(roles(t, costs, days, false).flex_grow(1)))
        .child(column(6).child(models(t, costs)).child(waste(t, costs).flex_grow(1)))
        .child(column(10).child(list((width - 24) * 10 / 27))),
      footer(t, costs),
    ];
  }
  const split = width >= SPLIT;
  return [
    headline(t, costs, days, width < STACK),
    kinds(t, costs, narrow),
    ...(split
      ? [h_flex().flex_none().gap(12).items_stretch()
        .child(v_flex().flex_1().min_w(0).child(roles(t, costs, days, false).flex_grow(1)))
        .child(v_flex().flex_none().w(300).gap(12).child(models(t, costs)).child(waste(t, costs).flex_grow(1)))]
      : [roles(t, costs, days, narrow), models(t, costs), waste(t, costs)]),
    list(width),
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
