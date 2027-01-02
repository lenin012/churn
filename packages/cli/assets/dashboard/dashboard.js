// The script of every dashboard page. `el` is its only global. Every page gets the nav's roadmap links from the
// snapshot; the rest of the code runs on the floor alone.

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === false || value == null) continue;
    if (name === "class") node.className = value;
    else if (name === "text") node.textContent = value;
    else if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else node.setAttribute(name, value === true ? "" : value);
  }
  node.append(...children.filter((child) => child != null));
  return node;
}

(() => {
  let listed;

  /** One link for each roadmap, before Onboarding. Only a change replaces them, so that focus stays. */
  function navigate(roadmaps) {
    const content = JSON.stringify(roadmaps);
    if (content === listed) return;
    listed = content;
    const nav = document.querySelector(".nav");
    for (const link of nav.querySelectorAll("[data-roadmap]")) link.remove();
    nav.querySelector('a[href="/onboarding/"]').before(...roadmaps.map(({ project, link }) => el("a", {
      href: link,
      "data-roadmap": true,
      "aria-current": new URL(link, location.href).pathname === location.pathname && "page",
      text: roadmaps.length === 1 ? "Roadmap" : project,
    })));
  }

  if (document.body.dataset.page !== "floor") {
    fetch("/snapshot.json", { cache: "no-store" })
      .then((response) => response.json())
      .then(({ roadmaps }) => navigate(roadmaps))
      // The static links stay, and the page says what it has to about its own data.
      .catch(() => {});
    return;
  }

  const PERIOD_MS = 5000;
  const STATIONS = ["request", "plan", "build", "review", "test", "gate"];
  const floor = document.getElementById("floor");
  const stale = document.getElementById("stale");

  const text = (tag, value, className) => el(tag, { class: className, text: value });
  const known = (value, show = String) => (value == null ? "not recorded" : show(value));
  const minutes = (value) => `${value} min`;
  const clock = (at) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;

  function ageOf(at) {
    const passed = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 60_000));
    if (passed < 60) return `${passed} min`;
    if (passed < 48 * 60) return `${Math.floor(passed / 60)} h`;
    return `${Math.floor(passed / (24 * 60))} d`;
  }

  /** A time that has passed, as its age. `tick` keeps it current without a redraw. */
  const age = (at) => el("time", { datetime: at, title: clock(at), "data-age": true, text: ageOf(at) });

  function tick() {
    for (const node of floor.querySelectorAll("[data-age]")) node.textContent = ageOf(node.getAttribute("datetime"));
  }

  const section = (title, ...children) => el("section", { class: "section" }, text("h2", title), ...children);

  function need({ project, title, ask, reason, command }) {
    return el("article", { class: "entry" },
      el("h3", { text: title }),
      el("div", { class: "meta" }, text("span", ask, "tag"), text("span", project)),
      reason ? text("p", reason, "reason") : null,
      el("p", {}, text("code", command, "command")));
  }

  /** A project that starts nothing until the owner runs the command. */
  function update({ project, commit, reason, nextStep }) {
    return el("article", { class: "entry" },
      el("h3", { text: `${project} waits for a newer Churn release` }),
      el("div", { class: "meta" }, text("span", "update Churn", "tag"), text("span", project),
        text("code", commit.slice(0, 7))),
      text("p", reason, "reason"),
      el("p", {}, text("code", nextStep, "command")));
  }

  function station(name, { state, done, of }) {
    return el("li", { class: `station ${state}` },
      el("i", { "aria-hidden": "true" }),
      text("span", name),
      of ? text("span", `${done} of ${of}`) : null,
      text("span", state));
  }

  const taskHarness = ({ role, state, harness, wait }) => el("li", {},
    text("span", role),
    text("span", state === "waiting" ? "queued" : state, "quiet"),
    text("span", harness ?? "harness not recorded"),
    wait ? text("span", `waits: ${wait}`) : null);

  // A dashboard that was started before this script still serves rows without harnesses.
  function row({ anchor, kind, project, title, since, tone, stations, harnesses = [] }) {
    return el("article", { id: anchor, class: `entry ${tone}` },
      el("h3", { text: title }),
      el("div", { class: "meta" },
        text("span", project),
        text("span", kind),
        tone === "attention" ? text("span", "needs you", "tag") : text("span", tone),
        since ? el("span", {}, "started ", age(since), " ago") : text("span", "not started")),
      el("ol", { class: "stations" }, ...STATIONS.map((name) => station(name, stations[name]))),
      harnesses.length ? el("ul", { class: "items" }, ...harnesses.map(taskHarness)) : null);
  }

  function emptyLine(latest) {
    return el("p", { class: "quiet" }, "Nothing is on the line.",
      ...(latest ? [` The latest landing was “${latest.title}”`, ...(latest.at ? [", ", age(latest.at), " ago"] : []), "."] : []));
  }

  function tokensOf({ tokens, missingTokenRuns }) {
    if (!tokens) return "not recorded";
    const input = tokens.input + tokens.cacheRead + tokens.cacheCreation;
    const partial = missingTokenRuns ? ` (partial: ${count(missingTokenRuns, "run")} without data)` : "";
    return `${input.toLocaleString()} in, ${tokens.output.toLocaleString()} out${partial}`;
  }

  function landing(landed) {
    const measures = [
      ["Floor time", known(landed.floorMinutes, minutes)],
      ["Final gate", known(landed.gateMinutes, minutes)],
      ["Changed lines", known(landed.changedLines)],
      ["Tokens", tokensOf(landed)],
      ["Implementer runs", known(landed.runs, ({ cold, resumed }) => `${cold} cold, ${resumed} resumed`)],
    ];
    return el("article", { class: "entry" },
      el("h3", { text: landed.title }),
      el("div", { class: "meta" },
        text("span", landed.project),
        el("code", { text: landed.commit }),
        landed.at ? el("span", {}, "landed ", age(landed.at), " ago") : text("span", "landing time not recorded")),
      el("dl", { class: "measures" },
        ...measures.map(([name, value]) => el("div", {}, text("dt", name), text("dd", value)))));
  }

  // Only Codex gives a window's length.
  const windowName = ({ window, model, windowMinutes }) => (windowMinutes
    ? `${windowMinutes}-minute`
    : `${window.replaceAll("_", " ")}${model ? ` ${model}` : ""}`);

  function verdictOf({ level, window, windowModel, windowMinutes, until }) {
    // Not a limit that was reached: a start asks the provider again, and this page does not.
    if (level === "slow" && !window) return [text("span", "no fresh, complete reading", "quiet")];
    return [
      text("span", level, level),
      window || windowMinutes
        ? text("span", `${windowName({ window, model: windowModel, windowMinutes })} window, until ${known(until, clock)}`, "quiet")
        : null,
    ];
  }

  function account({ account, provider, gateway, readAt, windows, verdicts }) {
    const codex = provider === "codex";
    const used = (percent) => (codex && percent === null ? "usage unavailable" : known(percent, (some) => `${some} % used`));
    if (gateway) {
      return el("article", { class: "entry" },
        el("h3", { text: account }),
        text("p", "Uses the model gateway, so it has no subscription reading.", "quiet"));
    }
    return el("article", { class: "entry" },
      el("h3", { text: codex ? `${account} (Codex)` : account }),
      el("div", { class: "meta" }, readAt ? el("span", {}, "read ", age(readAt), " ago") : text("span", "reading not recorded")),
      el("ul", { class: "items" }, ...windows.map((window) => el("li", {},
        text("span", windowName(window)),
        text("span", used(window.usedPercent)),
        text("span", `resets ${known(window.resetsAt, clock)}`, "quiet")))),
      el("ul", { class: "items" }, ...verdicts.map((verdict) => el("li", {},
        text("span", verdict.model ?? "Codex workers"),
        ...verdictOf(verdict)))));
  }

  function project({ project, items, later, evaluate, link }) {
    return el("article", { class: "entry" },
      el("h3", {}, el("a", { href: link, text: project })),
      el("ul", { class: "items" }, ...items.map((item) => el("li", {},
        text("span", item.stage, "quiet"),
        text("span", item.title),
        item.progress ? text("span", `${item.progress.done} of ${item.progress.of} merged`, "quiet") : null,
        item.needsOwner ? text("span", "Waits for you", "tag") : null))),
      text("p", `${later} later, ${evaluate} to evaluate`, "quiet"));
  }

  function statusOf(status) {
    if (!status) return "status unknown";
    if (status.state !== "blocked") return status.state;
    return `waiting for input${status.kind ? ` (${status.kind})` : ""}`;
  }

  function ownership({ order, role, parent, row, traced }) {
    const owner = `${order}, ${role ?? "role unknown"}`;
    return [
      order ? (row ? el("a", { href: `#${row}`, text: owner }) : text("span", owner)) : null,
      parent ? text("span", `started by ${parent}`) : null,
      order || parent ? null : text("span", traced ? "no work order or parent" : "work order and parent unknown", "quiet"),
    ];
  }

  function terminal(shown) {
    const { address, name, program, cwd, where, status, since } = shown;
    return el("li", {},
      el("code", { text: address }),
      text("span", name ?? "name unknown"),
      text("span", program ?? "program unknown"),
      text("span", cwd ?? "folder unknown", "quiet"),
      where ? text("span", where, "quiet") : null,
      text("span", statusOf(status)),
      since ? el("span", {}, "running ", age(since)) : text("span", "age unknown", "quiet"),
      ...ownership(shown));
  }

  function machine({ name, state, live, finished, why, terminals }) {
    const reach = state === "connected" ? "reachable"
      : state === "needs_login" ? "needs sign-in"
      : state == null || state === "unknown" ? "reachability unknown"
      : state;
    const counts = live == null ? [`counts unavailable: ${why}`] : [`${live} live`, `${finished} finished`];
    return el("article", { class: "entry" },
      el("h3", { text: name }),
      el("div", { class: "meta" }, ...[reach, ...counts].map((value) => text("span", value))),
      live === 0 ? text("p", "No live terminals.", "quiet") : null,
      terminals.length ? el("ul", { class: "items" }, ...terminals.map(terminal)) : null);
  }

  const inventory = ({ machines, problems }) => section("Terminals",
    problems.length ? el("div", { class: "notice" }, ...problems.map((problem) => text("p", problem))) : null,
    ...machines.map(machine));

  const runtime = ({ commit, takenAt, ahead }) => section("Runtime release",
    el("p", {}, el("code", { text: commit.slice(0, 7) }), " taken ", age(takenAt), " ago"),
    text("p", ahead == null ? "commits ahead unknown" : `${count(ahead, "commit")} ahead of the default branch`, "quiet"));

  function fullCheck({ repo, lastPass, failingSince, range }) {
    const at = (mark, none) => (mark
      ? [el("code", { text: mark.commit.slice(0, 7) }), ", ", age(mark.at), " ago"]
      : [none]);
    return el("article", { class: "entry" },
      el("h3", { text: repo.split("/").at(-1) }),
      el("dl", { class: "measures" },
        el("div", {}, text("dt", "Last pass"), el("dd", {}, ...at(lastPass, "none yet"))),
        el("div", {}, text("dt", "Failing since"), el("dd", {}, ...at(failingSince, "not failing")))),
      range ? el("p", {}, el("code", { text: `${range.from}..${range.to}` })) : null);
  }

  const RECAP_ITEMS = 20;
  const price = (usd) => (usd == null ? "unavailable" : `$${usd.toFixed(usd < 1 ? 4 : 2)}`);
  // A driver action may have no valid time, and then shows what is recorded.
  const when = (at) => (Number.isNaN(Date.parse(at)) ? at : clock(at));
  const entry = (...parts) => el("li", {}, ...parts.map((part) => (part ? text("span", part) : null)));

  function recapPart(title, items, gaps, empty, show) {
    return [
      text("h4", title),
      items.length ? el("ul", { class: "items" }, ...items.slice(0, RECAP_ITEMS).map(show)) : null,
      items.length > RECAP_ITEMS ? text("p", `${items.length - RECAP_ITEMS} more not shown`, "quiet") : null,
      ...gaps.map((gap) => text("p", `Gap: ${gap}`, "quiet")),
      items.length || gaps.length ? null : text("p", empty, "quiet"),
    ];
  }

  function recap({ project, needsYou, landed, reviewerNotes, doneInYourName, stopped, spend }) {
    return el("article", { class: "entry" },
      el("h3", { text: project }),
      ...recapPart("Needs you", needsYou.items, needsYou.gaps, "Nothing waits for you.", (item) => entry(
        item.action, item.title, item.id,
        item.since && `since ${when(item.since)}`,
        item.dependents.length && `holds up ${item.dependents.join(", ")}`,
        item.protectedPaths.length && `protected: ${item.protectedPaths.join(", ")}`,
        item.reason, `next: ${item.next}`)),
      ...recapPart("Landed", landed.items, landed.gaps, "Nothing landed.", (item) => entry(
        item.title, item.order, `landed ${when(item.at)}${item.restored ? " (restored)" : ""}`,
        `commit ${known(item.commit, (commit) => commit.slice(0, 7))}`,
        `changed lines: ${known(item.changedLines)}`,
        `first pass: ${known(item.firstPass, (passed) => (passed ? "yes" : "no"))}`,
        `lead time: ${known(item.leadMs, (ms) => minutes(Math.round(ms / 60_000)))}`,
        `price: ${price(item.listPriceUsd)}${item.partial ? " (partial)" : ""}`)),
      ...recapPart("Reviewer notes", reviewerNotes.items, reviewerNotes.gaps, "None.", (note) => entry(
        note.order, `${note.file}:${note.startLine}-${note.endLine}`,
        note.landing !== note.order && `landed by ${note.landing}`, note.text)),
      ...recapPart("Done in your name", [...doneInYourName.items, ...doneInYourName.undated], doneInYourName.gaps,
        "None.", (item) => entry(when(item.at), item.action, item.target, item.justification && `why: ${item.justification}`)),
      ...recapPart("Stopped", stopped.items, stopped.gaps, "None.", (item) => entry(
        when(item.at), item.label, `${item.kind} ${item.id}`, item.title, item.reason && `reason: ${item.reason}`)),
      text("h4", "Spend"),
      el("ul", { class: "items" },
        entry(`list price: ${price(spend.listPriceUsd)}` +
          (spend.partial ? ` (partial: ${count(spend.unpricedRuns, "run")} without a price)` : "")),
        entry(`per landing: ${price(spend.listPriceUsdPerLanding)}`),
        entry(`orders landed: ${known(spend.ordersLanded)}`),
        entry(`first-pass share: ${known(spend.firstPassShare)} (${spend.firstPassUnknown} unknown)`)),
      text("p", spend.basis, "quiet"),
      ...spend.gaps.map((gap) => text("p", `Gap: ${gap}`, "quiet")));
  }

  function draw({ warnings, needs, runtimeUpdates, line, terminals, landed, allowance, next, release, fullChecks, recaps }) {
    // A dashboard that was started before this script still serves a snapshot without the field.
    const urgent = [...(runtimeUpdates ?? []).map(update), ...needs.map(need)];
    const sections = [
      warnings.length ? el("div", { class: "notice" }, ...warnings.map((warning) => text("p", warning))) : null,
      urgent.length ? section("Needs you", ...urgent) : null,
      section("The line", ...(line.length ? line.map(row) : [emptyLine(landed[0])])),
      recaps ? section("Last 24 hours", ...recaps.map(recap)) : null,
      // A dashboard that was started before this script still serves a snapshot without these two.
      fullChecks?.length ? section("Full checks", ...fullChecks.map(fullCheck)) : null,
      terminals ? inventory(terminals) : null,
      landed.length ? section("Landed", ...landed.map(landing)) : null,
      allowance.length ? section("Allowance", ...allowance.map(account)) : null,
      next.length ? section("Next", ...next.map(project)) : null,
      release ? runtime(release) : null,
    ];
    floor.replaceChildren(...sections.filter(Boolean));
  }

  let drawn;
  let answeredAt;
  let timer;
  let running;

  async function refresh() {
    const own = new AbortController();
    running = own;
    try {
      const response = await fetch("/snapshot.json", { cache: "no-store", signal: own.signal });
      if (!response.ok) throw new Error(`snapshot.json answered ${response.status}`);
      const snapshot = await response.json();
      if (own.signal.aborted) return;
      navigate(snapshot.roadmaps);
      // A redraw would drop the owner's selection, so only a change makes one.
      // A recap's window moves with every answer, and alone changes nothing that shows.
      const recaps = snapshot.recaps?.map((found) => ({ ...found, from: undefined, to: undefined }));
      const content = JSON.stringify({ ...snapshot, recaps, at: undefined, roadmaps: undefined });
      if (content !== drawn) {
        draw(snapshot);
        drawn = content;
      }
      answeredAt = snapshot.at;
      stale.hidden = true;
    } catch (error) {
      if (own.signal.aborted) return;
      stale.textContent = answeredAt
        ? `The dashboard did not answer (${error.message}). This is the view of ${clock(answeredAt)}.`
        : `The dashboard did not answer (${error.message}). It will be asked again.`;
      stale.hidden = false;
    }
    tick();
    if (!document.hidden) timer = setTimeout(refresh, PERIOD_MS);
  }

  document.addEventListener("visibilitychange", () => {
    clearTimeout(timer);
    running?.abort();
    if (!document.hidden) refresh();
  });
  if (!document.hidden) refresh();
})();
