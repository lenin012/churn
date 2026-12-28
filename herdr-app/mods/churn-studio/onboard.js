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

// From "Before you start" in docs/ONBOARDING.md.
export const PREREQUISITES = [
  "The machine setup in the README's Set up (once) is done.",
  "It belongs to this installation's side: work or personal.",
  "It has at least one commit.",
  "Its checks pass on a clean checkout today, and its suite is short.",
  "It is on its default branch.",
  "It has no .factory/.",
];

// The states in which each command may be started.
const ALLOWED = { onboard: ["new", "launched", "registered", "missing-churn"], approve: ["patch-ready"] };

export function checkPath(path) {
  if (!path.startsWith("/") || /\p{Cc}/u.test(path)) {
    throw new Error("Studio takes only an absolute path without control characters.");
  }
  return path;
}

// Read only. `path` is what was picked, `top` the top folder of its repository.
export async function inspect(exec, path) {
  checkPath(path);
  const git = async (folder, ...args) => exec("git", ["-C", folder, ...args]);
  const line = (result) => result.stdout.replace(/\r?\n$/, "");
  const found = await git(path, "rev-parse", "--show-toplevel");
  if (found.code !== 0) return { path, top: null, branch: "", commit: false, factory: false };
  const top = checkPath(line(found));
  const [branch, head, factory] = await Promise.all([
    git(top, "branch", "--show-current"),
    git(top, "rev-parse", "--verify", "--quiet", "HEAD"),
    git(top, "ls-files", "--cached", "--others", "--", ".factory"),
  ]);
  return { path, top, branch: line(branch), commit: head.code === 0, factory: line(factory) !== "" };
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
  if (!usable || !ALLOWED[kind].includes(state)) return { state, command: null };
  openTerminal(run, inspected.top);
  return { state, command: state === "missing-churn" ? FIRST_COMMAND : COMMANDS[kind] };
}
