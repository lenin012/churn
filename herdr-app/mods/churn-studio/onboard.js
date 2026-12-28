// Onboarding a repository. No Herdr imports: `exec`, `run` and `pickFolder` are passed in.
//
// Herdr does not say that `argv` reaches a program literally, so no path is ever shell text here: the terminal opens
// in the repository through the `folder` field, and the owner runs a fixed command that names it as "$PWD".
import { readProjects } from "./actions.js";

export const SLUG = "adapt-the-factory";
const CHURN = 'churn="${CHURN_COMMAND:-${CHURN_STATE_DIR:-$HOME/.local/state/churn}/bin/churn}"';
// The single quotes make each one the same in bash, zsh and fish.
export const COMMANDS = {
  onboard: `sh -c '${CHURN}; exec "$churn" onboard "$PWD"'`,
  approve: `sh -c '${CHURN}; exec "$churn" home approve "$PWD"'`,
};
// Without the installed `churn`, as the README runs it.
export const FIRST_COMMAND = 'node "$CHURN_HOME/packages/cli/src/main.ts" onboard "$PWD"';

// The states in which each command may be started.
const ALLOWED = { onboard: ["new", "launched", "registered", "missing-churn"], approve: ["patch-ready"] };

export function checkPath(path) {
  if (!path.startsWith("/") || /\p{Cc}/u.test(path)) {
    throw new Error("Studio takes only an absolute path without control characters.");
  }
  return path;
}

// Host, owner and name of a remote. Never the URL: it may hold a password.
export function remoteName(url) {
  const found = /^(?:[a-z+]+:\/\/)?(?:[^@/]*@)?([^/:]+)(?::\d+\/|[:/])(.+?)(?:\.git)?\/?$/i.exec(url);
  return found ? `${found[1]}/${found[2]}` : "";
}

// Read only. `path` is what was picked, `top` the top folder of its repository.
export async function inspect(exec, path) {
  checkPath(path);
  const git = async (folder, ...args) => exec("git", ["-C", folder, ...args]);
  const line = (result) => result.stdout.replace(/\r?\n$/, "");
  const found = await git(path, "rev-parse", "--show-toplevel");
  if (found.code !== 0) return { path, top: null, branch: "", commit: false, factory: false };
  const top = checkPath(line(found));
  const [branch, head, factory, remote, status] = await Promise.all([
    git(top, "branch", "--show-current"),
    git(top, "rev-parse", "--verify", "--quiet", "HEAD"),
    git(top, "ls-files", "--cached", "--others", "--", ".factory"),
    git(top, "config", "--get", "remote.origin.url"),
    // No optional locks and no fsmonitor, as Churn reads: the index stays as it is and nothing of the repository runs.
    exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "-C", top, "status", "--porcelain"]),
  ]);
  return {
    path, top, branch: line(branch), commit: head.code === 0, factory: line(factory) !== "",
    remote: remoteName(line(remote)), changed: line(status).split("\n").filter(Boolean).length,
  };
}

// Null: nothing was picked. Folders are on this computer, so a remote `machine` gets no picker.
export async function choose({ exec, pickFolder }, machine) {
  if (machine) return { remote: machine };
  const folder = await pickFolder({ prompt: "Choose repository" });
  return folder === null ? null : inspect(exec, folder);
}

export const projectOf = (repo, projects) => projects?.find((p) => p.registered && p.repo === repo.top) ?? null;

// `projects` is null without Churn; `launch` is `{repo, at}` of the last onboarding started here.
export function onboardState(repo, projects, launch) {
  if (!projects) return "missing-churn";
  if (!repo.top) return "not-git";
  if (!repo.commit) return "no-commit";
  const project = projectOf(repo, projects);
  const orders = project?.orders ?? [];
  if (orders.some((o) => o.homePatch)) return "patch-ready";
  const adapt = orders.find((o) => o.slug === SLUG);
  if (adapt?.state === "blocked") return "needs-you";
  if (adapt?.state === "open") return "adapting";
  if (adapt?.state === "merged") return "ready";
  // A repository with a home may keep its old `.factory/`, so this comes after what its orders say.
  if (repo.factory) return "has-factory";
  if (project) return "registered";
  return launch?.repo === repo.top ? "launched" : "new";
}

// The step of the onboarding page that each state is at; 6: all five are done.
const STEPS = {
  "not-git": 2, "no-commit": 2, "has-factory": 2, "missing-churn": 3, new: 3, launched: 3, registered: 3,
  adapting: 4, "needs-you": 4, "patch-ready": 5, ready: 6,
};
// `state` is null while the factory data is not current: then the repository is still being checked.
export const currentStep = (repo, state) => (repo ? STEPS[state] ?? 2 : 1);
export const stepState = (step, current) => (step < current ? "done" : step === current ? "current" : "later");

export const adaptOrder = (project) => project?.orders.find((o) => o.slug === SLUG) ?? null;
// A patch of a later order waits for approval too, but that project has long been onboarded.
export function isOnboarding(project) {
  const adapt = adaptOrder(project);
  return Boolean(adapt?.homePatch) || ["open", "blocked"].includes(adapt?.state);
}

// What Studio can read of the repository without writing. `churn onboard` checks more, in the terminal.
// Changes in the working tree are reported, not refused (ADR 0061).
export const repoChecks = (repo) => [
  { label: "Remote", value: repo.remote || "No origin remote", ok: true },
  { label: "Current branch", value: repo.branch || "Detached HEAD", ok: Boolean(repo.branch) },
  {
    label: "Working tree",
    value: repo.changed ? `${repo.changed} changed ${repo.changed === 1 ? "file" : "files"}` : "Clean",
    ok: true,
  },
  { label: "Factory in the repository", value: repo.factory ? "Has .factory/" : "None yet", ok: !repo.factory },
];

export function openTerminal(run, repo) {
  checkPath(repo);
  run("space.new", { name: repo.split("/").filter(Boolean).at(-1) ?? repo, folder: repo, machine: "" });
}

// Reads again, then opens the terminal for `kind` only if its state still allows it. Nothing is typed there.
export async function start({ exec, run }, kind, repo) {
  const inspected = await inspect(exec, repo);
  let projects = null;
  try {
    projects = await readProjects(exec);
  } catch (e) {
    if (e.kind !== "missing") throw e;
  }
  const state = onboardState(inspected, projects, null);
  // A repository that is not ready for a factory is not started, with or without Churn.
  const usable = inspected.top && inspected.commit;
  if (!usable || !ALLOWED[kind].includes(state)) return { state, repo: inspected, command: null };
  openTerminal(run, inspected.top);
  return { state, repo: inspected, command: state === "missing-churn" ? FIRST_COMMAND : COMMANDS[kind] };
}
