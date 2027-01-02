import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";
import type { Account, AgentAdapter, LaunchMessage, LaunchRequest, McpServer, Role } from "@churn/contracts";
import { readDirection } from "./direction.ts";

/** ADR 0019: no role can lift these. */
const alwaysDenied = [
  "Bash(git commit *)",
  "Bash(git push *)",
  "Bash(git merge *)",
  "Bash(wt *)",
  "Bash(hc *)",
  // By name, because `.env.*` would refuse `.env.example` and a deny rule has no exceptions.
  ...[".env", ".env.local", ".env.*.local", ".env.development", ".env.production", ".env.staging", ".env.test"].map(
    (name) => `Read(//**/${name})`,
  ),
];

// A bare name in `--disallowedTools` removes the definition from the model's context. Not a role permission.
const removedTools = ["Artifact", "Workflow", "ScheduleWakeup", "AskUserQuestion", "ReportFindings", "ListAgents"];

const messages: Record<LaunchMessage, (brief: string) => string> = {
  start: (brief) => `Read the brief at ${brief} and do what it says.`,
  report: (brief) => `You have not reported yet. Read ${brief} again, finish your work, and end your final message as it says.`,
  continue: (brief) => `You were stopped. Read the brief at ${brief} again, because it may have changed, and continue.`,
  next: (brief) =>
    `Your next task is in the brief at ${brief}. Read it and do what it says. Report only on this task, as it says.`,
};

const permissionMode = ({ access, unlisted }: Role["permissions"]) =>
  unlisted === "deny" ? "dontAsk" : unlisted === "auto" ? "auto" : access === "write" ? "acceptEdits" : "manual";

/** `dontAsk` refuses a shell write, so say so before the worker tries one. */
function shellWriteWarning({ access, unlisted }: Role["permissions"]) {
  if (unlisted !== "deny") return [];
  const warning =
    "Do not write files through the shell: redirects to a file, heredocs, `tee`, `sed -i`, and the like are refused.";
  return [access === "write" ? `${warning} Use the Edit and Write tools from the start.` : warning];
}

const unlistedCommands: Record<Role["permissions"]["unlisted"], string> = {
  deny: "Any other command is refused, except some read-only ones that Claude Code runs without a rule, such as `cat` and `grep`. The refusals above still hold for those.",
  auto: "Claude Code's classifier decides on any other command.",
  ask: "Any other command may wait for approval.",
};

/** The launch's own shell rules, so that a worker need not find them out by being refused. */
function shellRules({ allow, deny }: { allow: string[]; deny: string[] }, unlisted: Role["permissions"]["unlisted"]) {
  const shell = (rules: string[]) => rules.filter((rule) => rule.startsWith("Bash(")).map((rule) => `\`${rule}\``);
  const allowed = shell(allow);
  return [
    "# Shell commands",
    "These are this launch's shell rules. `*` stands for any text; type the rest of a rule exactly.",
    ...(allowed.length ? ["Allowed:", allowed.map((rule) => `- ${rule}`).join("\n")] : ["Allowed: none."]),
    `Refused, even where an allowed rule matches: ${shell(deny).join(", ")}`,
    unlistedCommands[unlisted],
    "A pipe or chain (`|`, `&&`, `||`, `;`, `&`, a new line) is judged part by part. If one part may not run, none of it runs.",
  ].join("\n\n");
}

/**
 * Claude Code runs its read-only Git forms with no rule, and those can start a configured helper. So a role with
 * any `git --no-pager` rule is denied every plain `git <command>`, and a redirect of the output.
 */
function plainGitDenied({ unlisted, allow }: Role["permissions"]) {
  if (unlisted !== "deny" || !allow.some((rule) => rule.startsWith("Bash(git --no-pager "))) return [];
  return [...[..."abcdefghijklmnopqrstuvwxyz"].map((letter) => `Bash(git ${letter}*)`), "Bash(git *>*)"];
}

const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * The command that shows what one file changed between two commits (ADR 0115), or nothing for a path that cannot be
 * spelled in an exact rule: there `*` is a wildcard, and `>` meets a deny rule.
 */
export function fileDiffCommand(from: string, to: string, path: string): string | undefined {
  for (const id of [from, to]) if (!COMMIT_ID.test(id)) throw new Error(`not a full commit id: ${id}`);
  if (!/^[\w ./@+=,()[\]-]+$/.test(path)) return undefined;
  // zsh expands a leading `=`.
  const typed = /^(?!=)[\w./@+=,-]+$/.test(path) ? path : `'${path}'`;
  return "git --no-pager --literal-pathspecs -c core.fsmonitor=false diff --no-ext-diff --no-textconv --no-color " +
    `--find-renames ${from} ${to} -- ${typed}`;
}

/** The exact rule of each one-file diff that the launch may run. */
export function fileDiffRules({ fileDiffs }: Pick<LaunchRequest, "fileDiffs">): string[] {
  if (!fileDiffs) return [];
  const { from, to, paths } = fileDiffs;
  return paths.map((path) => {
    const command = fileDiffCommand(from, to, path);
    if (command === undefined) throw new Error(`no one-file diff command can name ${JSON.stringify(path)}`);
    return `Bash(${command})`;
  });
}

/**
 * The real paths of the files that the launch may read. Each must be a file, not a link, that is really below the
 * real run folder, with no character that would act as a wildcard in a rule.
 */
export function referenceFiles({ readFiles = [] }: Pick<LaunchRequest, "readFiles">, runDir: string): string[] {
  return readFiles.map((path) => {
    const file = lstatSync(path, { throwIfNoEntry: false })?.isFile() ? realpathSync(path) : undefined;
    if (!file?.startsWith(runDir + sep) || !/^[\w./-]+$/.test(file.slice(runDir.length + 1))) {
      throw new Error(`not a readable reference file of the run folder: ${JSON.stringify(path)}`);
    }
    return file;
  });
}

/** In a permission rule, `//` starts an absolute path. */
const rulePath = (path: string) => `/${path}`;

/** A server's name as Claude Code writes it in a tool's name, where two spellings can become one. */
const toolPrefix = (server: string) => server.replace(/[^A-Za-z0-9_-]/g, "_");

/** ADR 0074: the account's servers, without those that the project declares itself, which are the project's alone. */
function accountServers({ role, account }: LaunchRequest) {
  const own = new Set(Object.keys(role.mcpServers).map(toolPrefix));
  return Object.entries(account.mcpServers ?? {}).filter(([name]) => !own.has(name));
}

function permissions(request: LaunchRequest, runDir: string, brief: string, configDir: string) {
  const { role, churnPath } = request;
  const state = rulePath(dirname(dirname(churnPath)));
  const config = rulePath(configDir);
  const write = role.permissions.access === "write";
  return {
    allow: [
      ...role.permissions.allow,
      // ADR 0033 and ADR 0045: the only `churn` commands a worker may run, `churn rm` for write roles. The CLI refuses the others.
      // A review runs no check. An implementer runs only the bare command, so that it can name no check and no test file,
      // unless its factory's layered checks give it "unit", "integration", or both.
      ...(role.kind === "review" ? [] : ["Bash(churn check)"]),
      ...(role.kind === "review" || role.kind === "implement" ? [] : ["Bash(churn check *)"]),
      ...(request.namesFilesOf ?? []).flatMap((name) => [`Bash(churn check ${name})`, `Bash(churn check ${name} *)`]),
      ...(write ? ["Bash(churn rm *)"] : []),
      ...(write ? [`Edit(${rulePath(realpathSync(request.worktree))}/**)`] : []),
      `Read(${rulePath(brief)})`,
      ...referenceFiles(request, runDir).map((file) => `Read(${rulePath(file)})`),
      `Read(${rulePath(runDir)}/plugin/**)`,
      ...accountServers(request).flatMap(([name, { tools }]) => tools.map((tool) => `mcp__${name}__${tool}`)),
    ],
    deny: [
      ...role.permissions.deny,
      ...alwaysDenied,
      ...plainGitDenied(role.permissions),
      `Bash(${churnPath} *)`,
      // Denied by name, so that the classifier under `unlisted: auto` cannot allow `churn rm`.
      ...(write ? [] : ["Edit", "Write", "NotebookEdit", "Bash(churn rm *)"]),
      // Not all of the state directory: the brief and the skills are read from it.
      `Read(${state}/token)`,
      `Read(${state}/churn.sqlite*)`,
      `Read(${state}/projects/*/churn.sqlite*)`,
      `Read(${state}/daemon.*)`,
      `Read(${state}/definitions/**)`,
      `Edit(${state}/**)`,
      `Read(${config}/**)`,
      `Edit(${config}/**)`,
      // The factory is the owner's to change.
      ...(request.home ? [`Edit(${rulePath(request.home)}/**)`] : []),
    ],
  };
}

// Claude Code needs `type` to read a server with a `url`.
export const mcpServer = (server: McpServer) => ("url" in server ? { type: "http", ...server } : server);

/** Each event's groups from every source, in the sources' order. */
function hooks(sources: Role["hooks"]) {
  const events: Record<string, unknown[]> = {};
  for (const source of sources) {
    for (const [event, groups] of Object.entries(source.events)) (events[event] ??= []).push(...groups);
  }
  return events;
}

/** Writes the role's files into the run directory and returns the flags that name them. */
function render(request: LaunchRequest, runDir: string, brief: string, configDir: string): string[] {
  const { role } = request;
  const write = (name: string, body: string) => {
    const path = join(runDir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
    return path;
  };
  const json = (name: string, value: unknown) => write(name, `${JSON.stringify(value, null, 2)}\n`);

  // A check may outlast Claude Code's shell timeouts. The wrapper ends the attempt at this limit anyway.
  const shellTimeout = String(role.limits.minutes * 60_000);
  const rules = permissions(request, runDir, brief, configDir);
  // Not in `rules`, which the instructions list: the brief gives these commands.
  const diffs = fileDiffRules(request);
  const settings = json("settings.json", {
    permissions: { ...rules, allow: [...rules.allow, ...diffs] },
    autoMemoryEnabled: false,
    disableBundledSkills: true,
    promptSuggestionEnabled: false,
    awaySummaryEnabled: false,
    feedbackSurveyRate: 0,
    // Also keeps out the `claude-artifacts` server, which `--strict-mcp-config` lets in.
    enableArtifact: false,
    ...(role.promptCacheTtl && { promptCacheTtl: role.promptCacheTtl, subagentPromptCacheTtl: role.promptCacheTtl }),
    env: {
      CLAUDE_CODE_ENABLE_TODO_TOOLS: "1",
      // Otherwise a `cd` in one Bash command moves the later ones.
      CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: "1",
      BASH_DEFAULT_TIMEOUT_MS: shellTimeout,
      BASH_MAX_TIMEOUT_MS: shellTimeout,
    },
    ...(role.hooks.length && { hooks: hooks(role.hooks) }),
  });
  const mcp = json("mcp.json", {
    mcpServers: Object.fromEntries([
      ...Object.entries(role.mcpServers).map(([name, s]) => [name, mcpServer(s)]),
      ...accountServers(request).map(([name, { tools: _, ...server }]) => [name, mcpServer(server)]),
    ]),
  });
  const instructions = write(
    "instructions.md",
    [
      ...role.guidance.map((g) => `# ${g.path}\n\n${g.text}`),
      role.instructions,
      ...shellWriteWarning(role.permissions),
      ...(role.permissions.access === "write"
        ? ["Delete a file with `churn rm <path>`, one file at a time. Run it exactly as written, with no prefix such as `cd ...`."]
        : []),
      shellRules(rules, role.permissions.unlisted),
      ...(diffs.length ? ["Also allowed: each one-file diff command, exactly as your brief gives it."] : []),
    ].join("\n\n"),
  );
  const plugin = join(runDir, "plugin");
  rmSync(plugin, { recursive: true, force: true });
  for (const skill of role.skills) {
    for (const [file, text] of Object.entries(skill.files)) write(join("plugin/skills", skill.name, file), text);
  }

  return [
    "--setting-sources", "",
    "--settings", settings,
    "--mcp-config", mcp,
    "--strict-mcp-config",
    "--disallowedTools", ...removedTools,
    "--append-system-prompt-file", instructions,
    ...(role.skills.length ? ["--plugin-dir", plugin] : []),
  ];
}

export function createClaudeCodeAdapter(env: NodeJS.ProcessEnv = process.env): AgentAdapter {
  const home = env.HOME || homedir();
  const configDir = env.CHURN_CONFIG_DIR || join(home, ".config/churn");
  const claudeDir = (account: Account) => account.env.CLAUDE_CONFIG_DIR || join(home, ".claude");

  /** Where the session's transcript is, or will be. Unknown before the first turn when the folder name is hashed. */
  function transcript(account: Account, worktree: string, sessionId: string) {
    const projects = join(claudeDir(account), "projects");
    const slug = realpathSync(worktree).replace(/[^a-zA-Z0-9]/g, "-");
    const file = `${sessionId}.jsonl`;
    // Claude Code cuts and hashes a longer folder name, so look for the session in every folder.
    const folders = slug.length <= 200 ? [slug] : existsSync(projects) ? readdirSync(projects) : [];
    const path = folders.map((folder) => join(projects, folder, file)).find((p) => existsSync(p));
    if (path) return { path, exists: true };
    return { path: slug.length <= 200 ? join(projects, slug, file) : undefined, exists: false };
  }

  return {
    harness: "claude-code",

    async prepare(request) {
      mkdirSync(request.runDir, { recursive: true });
      const runDir = realpathSync(request.runDir);
      const brief = realpathSync(request.briefPath);
      const { role, sessionId, account } = request;
      const session = transcript(account, request.worktree, sessionId);
      const env: Record<string, string> = role.subagentModel === undefined ? {} : { CLAUDE_CODE_SUBAGENT_MODEL: role.subagentModel };
      return {
        argv: [
          "claude",
          "--model", role.harness.model,
          ...(role.harness.effort ? ["--effort", role.harness.effort] : []),
          "--permission-mode", permissionMode(role.permissions),
          session.exists ? "--resume" : "--session-id", sessionId,
          ...render(request, runDir, brief, configDir),
          // --mcp-config takes several values, so "--" keeps the message from being read as one.
          "--",
          messages[session.exists ? request.message : "start"](brief),
        ],
        env,
        ...(session.path && { transcriptPath: session.path }),
      };
    },

    direction: readDirection,

    async isTrusted(repo, account) {
      const file = account.env.CLAUDE_CONFIG_DIR ? join(claudeDir(account), ".claude.json") : join(home, ".claude.json");
      try {
        const { projects } = JSON.parse(readFileSync(file, "utf8"));
        return projects?.[realpathSync(repo)]?.hasTrustDialogAccepted === true;
      } catch {
        return undefined;
      }
    },
  };
}
