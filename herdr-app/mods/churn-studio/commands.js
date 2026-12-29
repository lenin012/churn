// The command guide: what to type, and what typing it does. Studio only copies these. No Herdr imports.
// The commands are those of `usage` in packages/cli/src/main.ts.

// One shell word, whatever the path holds. A shell closes, escapes and reopens the quotes around a quote.
const quoted = (path) => `'${path.replaceAll("'", "'\\''")}'`;

// Without `repo` the path is a placeholder to fill in.
export function guide(repo) {
  const path = repo ? quoted(repo) : "'<repo>'";
  return [
    ["churn dashboard", "Reads only; runs until Ctrl-C"],
    ["churn roster --json", "Settles finished work first, so it can start waiting work"],
    [`churn driver ${path}`, "Starts a Claude Code session"],
    [`churn console ${path}`, "Starts the Pi owner console; opening it calls no model"],
    [`churn report --repo ${path}`, "Costs and output as text; the Costs page in Studio draws the costs"],
    [`churn onboard ${path}`, "Acts, after it asks"],
    [`churn home approve ${path}`, "Acts, after it asks"],
  ].map(([command, label]) => ({ command, label }));
}

export const PLACES = [
  "A shell runs the commands you type, and nothing else.",
  "A workspace is a Herdr space of tabs and terminals, on one machine.",
  "A driver session is Claude Code in a project, where you talk the work through and hand it in.",
  "The owner console is Pi for one project; a direct edit there is an uncommitted change in your checkout.",
];
