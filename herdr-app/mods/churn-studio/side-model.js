// Ported from Herdr Power Tools (https://github.com/stefanoginella/herdr-powertools), commit 95cf11b:
// packages/hide-names/mods/side-names/spaces.js (machines, moving a space) and agents.js (urgency, ages).
// Copyright 2026 Stefano Ginella, Apache License 2.0. Power Tools' files derive from Herdr (https://herdr.dev),
// also Apache License 2.0. Modified for Churn Studio.
//
// What the sidebar lists. No Herdr imports: `node --test` runs this.
import { suggestProject } from "./project.js";
import { currentStation, groupOf } from "./work.js";

// One row for each order that waits for the owner, then one for each order in progress.
export function sidebarOrders(projects, items) {
  const row = (repo, order, needs) => {
    const station = currentStation(order) ?? "gate";
    const running = order.tasks.flatMap((task) => task.attempts).find((attempt) => attempt.result === "running");
    return {
      repo,
      id: order.order,
      name: order.slug ?? order.order,
      station: station[0].toUpperCase() + station.slice(1),
      needs,
      terminals: order.tasks.flatMap((task) => task.attempts.map((attempt) => attempt.terminal)).filter(Boolean),
      since: needs || !running ? null : Date.parse(running.startedAt),
    };
  };
  const rows = new Map();
  for (const item of items) {
    if (item.kind === "order") rows.set(`${item.repo}\n${item.id}`, row(item.repo, item.record, true));
  }
  for (const project of projects) {
    for (const order of project.orders) {
      const key = `${project.repo}\n${order.order}`;
      if (!rows.has(key) && groupOf(order, project.orders) === "In progress") rows.set(key, row(project.repo, order, false));
    }
  }
  return [...rows.values()];
}

// What the sidebar's "Agents" part lists: the orders, then every agent that is not the worker of one of them.
export function sidebarList(orders, agents, now) {
  const workers = new Set(orders.flatMap((order) => order.terminals));
  return { orders, agents: agentRows(agents.filter((agent) => !workers.has(agent.address)), now) };
}

export function age(ms) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

// Machines as groups, this computer first. `machines` are Herdr's, `known` those of `hc machine ls`.
export function machineGroups(spaces, machines, known) {
  const remote = new Set(
    [...spaces.map((s) => s.machine), ...machines.map((m) => m.name), ...known.map((m) => m.name)].filter(Boolean),
  );
  return [null, ...[...remote].sort()].map((name) => {
    const layout = machines.find((m) => m.name === name)?.layout;
    const state = known.find((m) => m.name === name)?.state;
    let status = "";
    if (name) {
      if (state === "needs_login") status = "Needs login";
      else if (layout === "ready" || (!layout && state === "connected")) status = "Connected";
      else status = layout === "loading" ? "Connecting…" : "Offline";
    }
    return { name, status, loading: layout === "loading", spaces: spaces.filter((s) => s.machine === name) };
  });
}

// What waits for the owner in the project a workspace is in. A workspace on another machine has none.
export function spaceNeeds(space, projects, cwd) {
  return suggestProject(space, projects, cwd)?.needs ?? 0;
}

// Where `space.move` puts a space: `index` counts every space from 1. Null: it cannot move there, as a
// space stays on its machine.
export function moveIndex(spaces, from, to) {
  const source = spaces.find((s) => s.id === from);
  const index = spaces.findIndex((s) => s.id === to);
  if (!source || index === -1 || from === to || source.machine !== spaces[index].machine) return null;
  return index + 1;
}

// The space `step` places from this one on the same machine, or null.
export function neighbor(spaces, id, step) {
  const own = spaces.find((s) => s.id === id);
  const same = spaces.filter((s) => s.machine === own?.machine);
  return own ? (same[same.indexOf(own) + step] ?? null) : null;
}

const URGENCY = { blocked: 4, done: 3, working: 2, idle: 1 };

// The plain agents of the terminals, the most urgent first.
export function agentRows(agents, now) {
  const names = agents.map((a) => {
    const program = a.program?.agent ? a.program.key : a.app || a.program?.name || "agent";
    return `${program} · ${a.space_name}`;
  });
  return agents
    .map((agent, i) => ({
      agent,
      name: names.indexOf(names[i]) === names.lastIndexOf(names[i]) ? names[i] : `${names[i]} · ${agent.tab_name}`,
      note:
        agent.status === "blocked" ? "Needs you"
        : agent.status === "done" ? "Done"
        : agent.since == null ? "" : age(now - agent.since),
    }))
    .sort((a, b) => (URGENCY[b.agent.status] ?? 0) - (URGENCY[a.agent.status] ?? 0) || b.agent.seq - a.agent.seq);
}
