import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, sep } from "node:path";
import type { AnnouncedSession, LateSessionAdapter, Role, Side } from "@churn/contracts";
import { fileDiffRules, referenceFiles } from "./claude-code.ts";
import { readCodexDirection } from "./codex-direction.ts";
import { actionTools, canGitMove, type HookRules, hookSettings, isShellRule, sandboxSettings, unknownRules } from "./codex-hook.ts";

type Env = Record<string, string | undefined>;

const featuresOff = [
  "apps", "plugins", "remote_plugin", "shell_snapshot", "multi_agent", "image_generation", "browser_use",
  "computer_use", "goals", "memories", "skill_mcp_dependency_install",
];

export const settingsOff = [
  'approval_policy="never"', 'web_search="disabled"', "agents.enabled=false", "project_doc_max_bytes=0",
  "skills.include_instructions=false", "skills.bundled.enabled=false",
];

export const codexHome = (env: Env) => env.CODEX_HOME || (env.HOME ? join(env.HOME, ".codex") : "");

/** The real path, or the path itself of something that does not exist. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Why a Codex agent may not start on this installation with this environment. */
export function codexProblem(side: Side | undefined, env: Env): string | undefined {
  if (side === "work") return "Codex does not run on a work installation, which has no gateway route for it";
  const given = codexHome(env);
  let home: string;
  try {
    if (!isAbsolute(given)) throw new Error("relative");
    home = realpathSync(given);
    if (!statSync(home).isDirectory()) throw new Error("not a directory");
  } catch {
    return "the Codex home is not an existing folder with an absolute path; set CODEX_HOME to one, or create ~/.codex";
  }
  // Codex loads both, so a link must not bring in what is kept elsewhere.
  for (const name of ["AGENTS.md", ".env"]) {
    const fix = `replace it with a file inside the Codex home`;
    try {
      const path = join(home, name);
      if (!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) continue;
      if (!realpathSync(path).startsWith(home + sep)) return `${name} in the Codex home links outside it; ${fix}`;
    } catch {
      return `${name} in the Codex home cannot be followed; ${fix}`;
    }
  }
  return undefined;
}

/** What a worker's shell and hook may not read, as concrete paths. */
function protectedPaths(state: string, config: string, home: string): string[] {
  const list = (path: string) => {
    try {
      return readdirSync(path);
    } catch {
      return [];
    }
  };
  const databases = (root: string) =>
    ["token", "churn.sqlite", "churn.sqlite-wal", "churn.sqlite-shm"].map((name) => join(root, name));
  return [
    ...databases(state),
    ...list(join(state, "projects")).flatMap((project) => databases(join(state, "projects", project))),
    ...list(state).filter((name) => name.startsWith("daemon.")).map((name) => join(state, name)),
    join(state, "definitions"),
    config,
    ...logins(home),
  ];
}

/** The files of the Codex home that hold a login, and where those that are links lead. */
function logins(home: string): string[] {
  const files = [join(home, ".env"), join(home, "auth.json")];
  const linked = files.filter((path) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink());
  return [...files, ...linked.map(real)];
}

/** Where the wrapper leaves the environment of a worker's checks for the runtime's tools, while its agent runs. */
export const codexCheckEnvFile = (runDir: string) => join(runDir, "codex-check-env.json");

function instructions(role: Role, diffs: boolean, skills: string[], tools: string[], actions: HookRules["actions"]) {
  const { access, allow, deny } = role.permissions;
  const listed = (rules: string[]) => rules.map((rule) => `- \`${rule}\``).join("\n");
  const shell = allow.filter(isShellRule);
  const names = Array.isArray(actions.check)
    ? actions.check.length
      ? ` \`churn_check\` takes no \`check\`, or one of: ${actions.check.map((name) => `\`${name}\``).join(", ")}.`
      : " `churn_check` takes no `check`."
    : "";
  const churn = tools.length
    ? `The \`churn\` server gives you these tools: ${tools.map((name) => `\`${name}\``).join(", ")}. Where your brief ` +
      "says `churn check …` or `churn rm <path>`, call the tool; the shell form is refused." + names
    : "`churn check` and `churn rm` are not available here.";
  return [
    ...role.guidance.map((g) => `# ${g.path}\n\n${g.text}`),
    role.instructions,
    "# Shell commands",
    "These are this launch's shell rules. `*` stands for any text; type the rest of a rule exactly.",
    shell.length ? `Allowed:\n\n${listed(shell)}` : "Allowed by the role: none.",
    ...(diffs ? ["Also allowed: each one-file diff command, exactly as your brief gives it."] : []),
    "Also allowed: commands that only read, such as `cat`, `ls`, `grep`, `rg`, `find` and `sed -n`.",
    ...(deny.length ? [`Refused by the role, even where an allowed rule matches:\n\n${listed(deny)}`] : []),
    "Always refused: `git commit`, `git push`, `git merge`, `wt`, `hc`, `.env` files, the factory's state and " +
      "configuration, output redirected to a file, variable assignments and expansions, `cd` before another command, " +
      "a wildcard that may lead out of the worktree, a recursive read (such as `find`, `rg`, `grep` or `ls -R`) " +
      "of a folder that holds a protected path, and any other command. " +
      "A pipe or chain is judged part by part, and if one part may not run, none of it runs.",
    ...(access === "write" ? [canGitMove(role.permissions)
      ? "Change files with `apply_patch`. You may also use `git mv <from> <to>` or `git mv -- <from> <to>` with exactly two plain, unprotected worktree paths."
      : "Change files only with `apply_patch`."] : []),
    churn,
    ...(role.setupCommands.length
      ? [
          `These setup commands have already run in the worktree. This session has no network to run them again:\n\n${
            listed(role.setupCommands)
          }`,
        ]
      : []),
    ...(skills.length ? [`# Skills\n\nRead a skill's files when its task fits:\n\n${listed(skills)}`] : []),
  ].join("\n\n");
}

/** A version 7 UUID, whose first 48 bits are the time that it was made. */
const uuid7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Where Codex records the session of this ID, if exactly one file is there and says that it is that session's. */
function sessionFile(env: Env, id: string): string | undefined {
  const home = realpathSync(codexHome(env));
  const second = Math.floor(parseInt(id.replace("-", "").slice(0, 12), 16) / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  // The name holds the local time, which may be rounded otherwise than the ID's.
  const found = [-1, 0, 1].flatMap((offset) => {
    const time = new Date((second + offset) * 1000);
    const [year, month, day] = [String(time.getFullYear()), two(time.getMonth() + 1), two(time.getDate())];
    const clock = [time.getHours(), time.getMinutes(), time.getSeconds()].map(two).join("-");
    const path = join(home, "sessions", year, month, day, `rollout-${year}-${month}-${day}T${clock}-${id}.jsonl`);
    return lstatSync(path, { throwIfNoEntry: false }) ? [path] : [];
  });
  if (found.length !== 1 || realpathSync(found[0]) !== found[0]) return undefined;
  const meta = JSON.parse(readFileSync(found[0], "utf8").split("\n", 1)[0]);
  return meta.type === "session_meta" && meta.payload?.id === id ? found[0] : undefined;
}

export function createCodexAdapter(env: NodeJS.ProcessEnv = process.env): LateSessionAdapter {
  const home = env.HOME || homedir();
  const config = env.CHURN_CONFIG_DIR || join(home, ".config/churn");
  let announced: string | undefined;

  return {
    harness: "codex",

    async prepare(request) {
      const { role } = request;
      const { access, unlisted, allow, deny } = role.permissions;
      if (role.hooks.length) throw new Error(`a Codex role takes no hooks, and ${role.name} has some`);
      if (Object.keys(role.mcpServers).length) {
        throw new Error(`a Codex role takes no MCP servers, and ${role.name} has some`);
      }
      if (unlisted !== "deny") throw new Error(`a Codex role must deny unlisted actions, and ${role.name} does not`);
      const unknown = unknownRules(allow, deny);
      if (unknown.length) throw new Error(`Codex cannot enforce these rules of ${role.name}: ${unknown.join(", ")}`);

      mkdirSync(request.runDir, { recursive: true });
      const runDir = realpathSync(request.runDir);
      const brief = realpathSync(request.briefPath);
      const worktree = realpathSync(request.worktree);
      const diffs = fileDiffRules(request);
      // The profile already reads the run folder, so this only refuses a bad path.
      referenceFiles(request, runDir);
      const roots = [dirname(dirname(request.churnPath)), config, codexHome({ HOME: home, ...request.account.env })] as const;
      const [state, configDir, codex] = roots.map(real);
      const actions: HookRules["actions"] = {
        check: role.kind === "review" || (request.isolated && !request.isolatedChecks)
          ? false : role.kind === "implement" ? (request.namesFilesOf ?? []) : "any",
        rm: access === "write",
      };
      const checks = actions.check === false ? {} : { checks: true as const };
      const rules: HookRules = {
        access,
        worktree,
        // The hook compares paths as they are typed, so it needs both spellings of a linked one.
        protected: [...new Set([
          ...protectedPaths(state, configDir, codex),
          ...protectedPaths(...roots),
          codexCheckEnvFile(runDir),
          codexCheckEnvFile(request.runDir),
        ])],
        allow: [...allow, ...diffs],
        deny,
        actions,
        ...(request.isolated ? { isolatedRun: { id: request.runId, worktree, ...checks } } : {}),
      };
      const { actionsServer } = request;
      const tools = actionsServer ? actionTools(actions) : [];
      const server = tools.length
        ? [
            `command=${JSON.stringify(process.execPath)}`,
            `args=${JSON.stringify([actionsServer, request.churnPath, runDir])}`,
            `enabled_tools=${JSON.stringify(tools)}`,
            // With the approval policy `never`, Codex would refuse a tool that writes.
            'default_tools_approval_mode="approve"',
            "required=true",
            // A check outlasts Codex's default.
            `tool_timeout_sec=${Math.ceil(role.limits.minutes * 60)}`,
          ].map((setting) => `mcp_servers.churn.${setting}`)
        : [];
      const rulesPath = join(runDir, "codex-rules.json");
      writeFileSync(rulesPath, `${JSON.stringify(rules, null, 2)}\n`);
      rmSync(join(runDir, "skills"), { recursive: true, force: true });
      const skills = role.skills.flatMap((skill) =>
        Object.entries(skill.files).map(([file, text]) => {
          const path = join(runDir, "skills", skill.name, file);
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, text);
          return path;
        }),
      );

      const settings = [
        ...settingsOff,
        ...sandboxSettings(rules),
        `projects={${JSON.stringify(real(request.repo))}={trust_level="untrusted"}}`,
        `developer_instructions=${JSON.stringify(instructions(role, diffs.length > 0, skills, tools, actions))}`,
        ...server,
        ...hookSettings(rulesPath),
      ];
      return {
        argv: [
          "codex", "exec", "--ignore-user-config", "--ignore-rules", "--json", "-o", join(runDir, "last-message.txt"),
          "--model", role.harness.model,
          ...(role.harness.effort ? ["--effort", role.harness.effort] : []),
          "--cd", worktree,
          ...featuresOff.flatMap((name) => ["--disable", name]),
          ...settings.flatMap((setting) => ["-c", setting]),
          `Read the brief at ${brief} and do what it says.`,
        ],
        env: {},
      };
    },

    direction: readCodexDirection,

    async isTrusted() {
      return undefined;
    },

    announcedSession(line, agentEnv): AnnouncedSession | undefined {
      try {
        if (announced === undefined) {
          const event = JSON.parse(line);
          if (event.type !== "thread.started" || !uuid7.test(event.thread_id)) return undefined;
          announced = event.thread_id as string;
        }
        const transcriptPath = sessionFile(agentEnv, announced);
        return transcriptPath ? { sessionId: announced, transcriptPath } : undefined;
      } catch {
        return undefined;
      }
    },
  };
}
