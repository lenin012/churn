// Which project the factory view means, and how churn is called. No Herdr imports: `node --test` runs this.

// The shell reads the environment, which a mod cannot.
const CHURN = 'state="${CHURN_STATE_DIR:-$HOME/.local/state/churn}"; churn="${CHURN_COMMAND:-$state/bin/churn}"; [ -x "$churn" ] || exit 127';
export const CALL = `${CHURN}; "$churn" "$@"`;
// $1 goes into a new file, whose path follows the last argument.
export const CALL_WITH_FILE = `${CHURN}; mkdir -p "$state/intake" && file=$(mktemp "$state/intake/XXXXXX") && printf %s "$1" >"$file" || exit; shift; "$churn" "$@" "$file"`;

function errorLine({ code, stderr }) {
  const lines = (stderr ?? "").trim().split("\n");
  return (
    lines.find((line) => /error|not found|no such file|denied|unknown|refused/i.test(line)) ??
    (lines.at(-1) || `churn exited ${code}`)
  );
}

function failure(kind, message) {
  return Object.assign(new Error(message), { kind });
}

// `kind`: "missing" (no churn), "refused" (churn said no) or "unknown" (the outcome is not known).
export async function callChurn(exec, args, { text, timeout } = {}) {
  const command = text === undefined ? [CALL, "churn", ...args] : [CALL_WITH_FILE, "churn", text, ...args];
  let result;
  try {
    result = await exec("sh", ["-c", ...command], timeout === undefined ? {} : { timeout });
  } catch (e) {
    throw failure("unknown", e.message ?? String(e));
  }
  if (result.code === 127) throw failure("missing", "Churn is not installed on this computer");
  if (result.code !== 0) throw failure("refused", errorLine(result));
  return { stdout: result.stdout, stderr: result.stderr };
}

export function joinProjects(factories, roster, requests) {
  const projects = new Map();
  const project = ({ repo, name }) => {
    let found = projects.get(repo);
    if (!found) {
      found = { repo, name, label: name, registered: false, running: 0, orders: [], features: [], requests: [] };
      projects.set(repo, found);
    }
    return found;
  };
  for (const factory of factories ?? []) project(factory).registered = true;
  for (const entry of roster ?? []) {
    Object.assign(project(entry), {
      running: entry.running ?? 0,
      orders: entry.orders ?? [],
      features: entry.features ?? [],
    });
  }
  for (const request of requests ?? []) project(request).requests.push(request);

  const all = [...projects.values()];
  const repeated = (values, value) => values.indexOf(value) !== values.lastIndexOf(value);
  const names = all.map((p) => p.name);
  for (const p of all) {
    if (repeated(names, p.name)) p.label = `${p.name} (${p.repo.split("/").at(-2) || "/"})`;
  }
  // Parent folders can share a name too.
  const labels = all.map((p) => p.label);
  for (const p of all) {
    if (repeated(labels, p.label)) p.label = `${p.name} (${p.repo})`;
  }
  return all;
}

// `projects` is null until one read has succeeded. `error` is that of the latest read.
export function readState(projects, error) {
  if (!projects) {
    if (!error) return "loading";
    return error.kind === "missing" ? "missing" : "unavailable";
  }
  if (error) return "stale";
  return projects.length ? "ready" : "empty";
}

// Reads run at most 50 s apart, so records this old missed two or more of them.
export const STALE_AFTER = 120_000;
export const isOld = (state, dataAt, now) => state === "stale" && now - dataAt >= STALE_AFTER;

// The rules of churn-carbon-desk/workspace.js.
export function suggestProject(space, projects, cwd) {
  if (!space || space.machine) return null;
  if (space.named && space.name) {
    const named = projects.filter((project) => project.name === space.name);
    if (named.length === 1) return named[0];
  }
  for (const path of [cwd, space.folder]) {
    if (!path) continue;
    const folder = path.replace(/\/+$/, "");
    let match = null;
    for (const project of projects) {
      if ((folder === project.repo || folder.startsWith(`${project.repo}/`)) && (!match || project.repo.length > match.repo.length)) {
        match = project;
      }
    }
    if (match) return match;
  }
  return null;
}

// The open workspace of a project: the selected one if it is of that project, else the first. `folderOf` gives the
// folder of a workspace.
export function spaceOf(repo, spaces, projects, folderOf) {
  const open = spaces.filter((space) => suggestProject(space, projects, folderOf(space))?.repo === repo);
  return open.find((space) => space.active) ?? open[0] ?? null;
}

// What the panel shows once a workspace is selected: its registered project, or else its folder. `top`: the top folder
// of the Git repository it is in, or null.
export function followed(project, space, folder, top) {
  if (project) return { project: project.repo, outside: null };
  // The machine is part of the path, so that it never matches a project of this computer.
  const path = space.machine ? `${space.machine}:${folder}` : top ?? folder;
  const remote = space.machine ? { machine: space.machine, name: space.name } : {};
  return { project: path, outside: { path, git: Boolean(top), ...remote } };
}

// The folder with no factory that the view is on, or null. A project picked since, or onboarded since, ends it.
export function outsideOf({ project, outside }, projects) {
  if (!outside || outside.path !== project) return null;
  return projects.some((p) => p.repo === project && p.registered) ? null : outside;
}

export function lockTarget(project) {
  return Object.freeze({ repo: project.repo, label: project.label });
}

// Stale data is for looking at: an action passes the read state and waits for a current read.
export function checkTarget(target, projects, state = "ready") {
  if (state !== "ready") throw new Error("The factory data is not current. Refresh, then try again.");
  const project = projects?.find((p) => p.repo === target.repo);
  if (!project) throw new Error(`${target.label} is no longer listed. Pick a project again.`);
  if (!project.registered) throw new Error(`${target.label} is not registered with Churn.`);
  return project;
}

// Two factories with the same id can hold the same order id, and `churn` takes only the id.
export function checkOrder(target, orderId, projects, state) {
  const project = checkTarget(target, projects, state);
  const holders = projects.filter((p) => p.orders.some((o) => o.order === orderId));
  if (holders.length > 1) {
    throw new Error(`${orderId} is in two repositories (${holders.map((p) => p.repo).join(", ")}). Give each factory its own id.`);
  }
  if (holders[0] !== project) throw new Error(`${orderId} is not an order of ${target.label}.`);
  return project.orders.find((o) => o.order === orderId);
}
