import { realpathSync } from "node:fs";
import { join, posix } from "node:path";
import { text } from "node:stream/consumers";
import { createClaudeCodeAdapter, launch, writeReport } from "@sf/agents";
import type { Change, FactoryDefinition, Problem, StateResponse, UserConfig } from "@sf/contracts";
import {
  checkAccount,
  commitSource,
  diffDefinitions,
  directorySource,
  factoryIdProblem,
  loadDefinition,
  loadUserConfig,
  registerFactory,
  type Source,
} from "@sf/definition";
import { readDefinition, saveDefinition, statePaths } from "@sf/journal";
import { connect } from "./client.ts";
import { checkout, configDir, print, printJson, required, type Command } from "./context.ts";

const SECTIONS = ["roles", "checks", "stages", "suites"] as const;
const SHOWN_VALUE = 60;

const format = ({ level, file, path, message }: Problem) => `${level} ${posix.join(".factory", file)}${path}: ${message}`;

const count = (found: Problem[], level: Problem["level"]) => found.filter((problem) => problem.level === level).length;

/** The definition and every problem with it, those that need the user config included. */
async function check(repo: string, user: UserConfig, source: Source = directorySource(repo)) {
  const loaded = await loadDefinition(source);
  const problems = [...loaded.problems];
  if (loaded.ok) {
    const { id, account } = loaded.definition;
    // The checkout itself may be listed under another spelling of its path.
    const others = user.factories.filter((factory) => realpathOr(factory.path) !== repo);
    const found = [await factoryIdProblem({ ...user, factories: others }, repo, id), checkAccount(user, account, repo)];
    problems.push(...found.filter((problem) => problem !== undefined));
  }
  return { loaded, problems, valid: loaded.ok && count(problems, "error") === 0 };
}

function realpathOr(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Throws with every problem unless the definition is valid. */
async function validDefinition(repo: string, user: UserConfig, source?: Source) {
  const { loaded, problems, valid } = await check(repo, user, source);
  if (!valid || !loaded.ok) throw new Error(`.factory/ is not valid\n${problems.map(format).join("\n")}`);
  return loaded;
}

const shorten = (value: unknown) => {
  const json = JSON.stringify(value);
  return json.length > SHOWN_VALUE ? `${json.slice(0, SHOWN_VALUE)}...` : json;
};

function describeChanges(changes: Change[]): string {
  const sign = { add: "+", change: "~", remove: "-" };
  const counts = (["add", "change", "remove"] as const).flatMap((kind) =>
    SECTIONS.flatMap((section) => {
      const names = changes.filter((c) => c.kind === kind && c.path.split(".")[0] === section && c.path.split(".").length === 2);
      return names.length ? [`${sign[kind]} ${names.length} ${names.length === 1 ? section.slice(0, -1) : section}`] : [];
    }),
  );
  const lines = changes.map(({ kind, path, before, after }) =>
    kind === "change" ? `~ ${path}: ${shorten(before)} -> ${shorten(after)}` : `${sign[kind]} ${path}`,
  );
  return [...(counts.length ? [counts.join(", ")] : []), ...lines].join("\n");
}

async function appliedHash(daemon: Awaited<ReturnType<typeof connect>>, id: string) {
  const { factories } = await daemon.request<StateResponse>("/api/state");
  return factories.find((factory) => factory.id === id)?.applied;
}

/** The committed `.factory/` of the target branch, which must say what the working copy says. */
async function committed(repo: string, user: UserConfig, working: { definition: FactoryDefinition; hash: string }) {
  const { target } = working.definition.merge;
  const loaded = await loadDefinition(commitSource(repo, `refs/heads/${target}`));
  if (!loaded.ok || loaded.hash !== working.hash) {
    throw new Error(`.factory/ differs from the one committed on ${target}; commit it, or pass --working-copy`);
  }
  return loaded;
}

export const factoryCommands: Record<string, Command> = {
  register: {
    usage: "register [directory]",
    async run({ env, args: [directory] }) {
      const repo = checkout(directory);
      await registerFactory(configDir(env), repo);
      print(`sf: registered ${repo}`);
      print(`Its account and tree are set in ${join(configDir(env), "config.yaml")}.`);
    },
  },

  trust: {
    usage: "trust [directory]",
    async run({ env, args: [directory] }) {
      const repo = checkout(directory);
      const loaded = await loadDefinition(directorySource(repo));
      if (!loaded.ok) throw new Error(`.factory/ is not valid\n${loaded.problems.map(format).join("\n")}`);
      const user = await loadUserConfig(configDir(env));
      process.chdir(repo);
      launch(user, { account: loaded.definition.account, secrets: [] }, ["claude"]);
    },
  },

  validate: {
    usage: "validate [directory] [--json]",
    options: { json: { type: "boolean" } },
    async run({ env, args: [directory], flags }) {
      const { problems, valid } = await check(checkout(directory), await loadUserConfig(configDir(env)));
      if (!valid) process.exitCode = 1;
      if (flags.json) return printJson({ valid, problems });
      problems.forEach((problem) => print(format(problem)));
      const errors = count(problems, "error");
      const warnings = count(problems, "warning");
      print(`sf: ${valid ? "valid" : "invalid"}, ${errors} errors${warnings ? `, ${warnings} warnings` : ""}`);
    },
  },

  plan: {
    usage: "plan [directory] [--json]",
    options: { json: { type: "boolean" } },
    async run({ env, args: [directory], flags }) {
      const daemon = await connect(env);
      const repo = checkout(directory);
      const user = await loadUserConfig(configDir(env));
      const { definition, hash } = await validDefinition(repo, user);
      const applied = await appliedHash(daemon, definition.id);
      const before = applied
        ? await readDefinition(statePaths(env), applied)
        : (Object.fromEntries(SECTIONS.map((section) => [section, {}])) as unknown as FactoryDefinition);
      const changes = applied === hash ? [] : diffDefinitions(before, definition);
      if (flags.json) return printJson({ applied: applied ?? null, hash, changes });
      print(changes.length ? describeChanges(changes) : "sf: no changes");
      await committed(repo, user, { definition, hash }).catch(() => {
        print(`note: this differs from what is committed on ${definition.merge.target}, so \`sf apply\` would refuse it`);
      });
    },
  },

  apply: {
    usage: "apply [directory] [--working-copy]",
    options: { "working-copy": { type: "boolean" } },
    async run({ env, args: [directory], flags }) {
      const daemon = await connect(env);
      const repo = checkout(directory);
      const user = await loadUserConfig(configDir(env));
      if (!user.factories.some((factory) => realpathOr(factory.path) === repo)) {
        throw new Error(`${repo} is not registered; run \`sf register ${repo}\``);
      }
      const working = await validDefinition(repo, user);
      const chosen = flags["working-copy"] ? working : await committed(repo, user, working);
      const { definition, hash } = chosen;

      const roles = Object.values(definition.roles);
      if (roles.some((role) => role.harness.type === "claude-code")) {
        const trusted = await createClaudeCodeAdapter(env).isTrusted(repo, user.accounts[definition.account]!);
        // Undefined means Claude Code has no readable record at all, so nothing was ever trusted there.
        if (trusted !== true) throw new Error(`Claude Code does not trust ${repo}; run \`sf trust ${repo}\``);
      }

      if ((await appliedHash(daemon, definition.id)) === hash) return print("sf: no changes");
      await saveDefinition(statePaths(env), hash, definition);
      await daemon.execute({ type: "definition.apply", factory: definition.id, hash });
      print(`sf: applied ${hash.slice(0, 7)}`);
    },
  },

  report: {
    usage: "report <run> --outcome <word>   (the report's text comes on stdin)",
    options: { outcome: { type: "string" } },
    async run({ env, args: [run], flags }) {
      const id = required(run, this.usage);
      const outcome = required(flags.outcome as string | undefined, this.usage);
      if (!/^[a-z0-9]+-\d+\/[^/]+\/\d+$/.test(id)) throw new Error(`"${id}" is not a run id`);
      const body = process.stdin.isTTY ? "" : await text(process.stdin);
      await writeReport(statePaths(env).run(id), id, { outcome, text: body });
      print(`sf: reported ${outcome} for ${id}`);
    },
  },

  launch: {
    usage: "launch --account <name> [--secret <NAME>]... -- <command>...",
    options: { account: { type: "string" }, secret: { type: "string", multiple: true } },
    raw: true,
    async run({ env, args, flags }) {
      const account = required(flags.account as string | undefined, this.usage);
      required(args[0], this.usage);
      const secrets = (flags.secret as string[] | undefined) ?? [];
      launch(await loadUserConfig(configDir(env)), { account, secrets }, args);
    },
  },
};
