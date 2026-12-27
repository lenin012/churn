// `churn console`: an interactive Pi for the owner in a registered project's main checkout (ADR 0075).
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gatewayToken, replaceProcess } from "@churn/agents";
import type { UserConfig } from "@churn/contracts";
import { statePaths } from "@churn/journal";
import { type Binding, fingerprint, type Route } from "../assets/owner-console/binding.ts";
import { configDir } from "./admission.ts";
import { assertInCheckout, driverProject } from "./driver-project.ts";
import { agentDir, assertPiRoute, piEnvironment, piSignIn, workPiModels } from "./pi.ts";
import { canonical } from "./project-home.ts";
import { loadFactory, writeShim } from "./start.ts";

const assetsDir = fileURLToPath(new URL("../assets/owner-console/", import.meta.url));

/** The extension refuses requests in `attach.ts`. Without it, a Pi with a sign-in or a token would send anything. */
export function assertGuardBuilt(assets = assetsDir): void {
  if (!existsSync(join(assets, "attach.ts"))) {
    throw new Error("`churn console` does not start yet: this Churn has no request guard, so Pi is not run");
  }
}

interface Access {
  route: Route;
  /** The account's sign-in file, of a personal route. */
  auth?: string;
  /** The gateway's token and the account's `models.json`, of a work route. */
  token?: string;
  models?: string;
}

/** The model route of the factory's account. What is missing for one gives none, with its remedy. */
export async function consoleRoute(repo: string, config: UserConfig, account: string): Promise<Access> {
  try {
    if (config.side === undefined) {
      throw new Error(`no side is declared: set "side: work" or "side: personal" in ${join(configDir(), "config.yaml")}`);
    }
    if (config.side === "personal") {
      const { definition } = await loadFactory(repo);
      const { model } = definition.roles[definition.foreman]!.harness;
      if (!model.startsWith("openai-codex/")) {
        throw new Error(`the foreman role runs model "${model}": set an openai-codex/<model> in its worker.md`);
      }
      return { route: { kind: "personal", model }, auth: piSignIn(config, account) };
    }
    const models = workPiModels(config, account);
    const remedy = `set accounts.${account}.piModels to anthropic/<model> IDs in ${join(configDir(), "config.yaml")}`;
    assertPiRoute(config, account, models, remedy);
    const { env, piSignInDir } = config.accounts[account]!;
    return {
      route: {
        kind: "work",
        model: models.foreman,
        models: [...new Set(Object.values(models))],
        baseUrl: env.ANTHROPIC_BASE_URL!.trim(),
      },
      token: gatewayToken(config, account),
      models: join(piSignInDir!, "models.json"),
    };
  } catch (error) {
    return { route: { kind: "none", reason: (error as Error).message.replace(/\s*\n\s*/g, " ") } };
  }
}

/** Where the console of one checkout keeps its sessions, agent directories and copy of the extension. */
export const consoleFolder = (top: string, repo: string) =>
  join(top, "owner-console", createHash("sha256").update(canonical(repo)).digest("hex").slice(0, 16));

const privateDir = (dir: string) => {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  return dir;
};

/** Pi writes this file, so it is the console's own. Other keys stay. */
function writeSettings(dir: string) {
  const file = join(dir, "settings.json");
  let settings: unknown = {};
  if (existsSync(file)) {
    try {
      settings = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      // The parse error quotes the file.
      throw new Error(`${file} is not valid JSON: move it away`);
    }
  }
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) {
    throw new Error(`${file} holds no object: move it away`);
  }
  if ("httpProxy" in settings) throw new Error(`${file} sets httpProxy, which would move the model route: remove it`);
  writeFileSync(file, JSON.stringify({ ...settings, cacheWarming: "off" }, null, 2), { mode: 0o600 });
}

/** The route's own agent directory, never one of the roles'. */
function prepareAgentDir(folder: string, { route, auth, models }: Access): string {
  const dir = route.kind === "personal" ? agentDir(folder, auth) : privateDir(join(folder, route.kind));
  if (route.kind === "personal" && existsSync(join(dir, "models.json"))) {
    throw new Error(`${join(dir, "models.json")} could move the model route: move it away`);
  }
  if (route.kind === "work") {
    if (existsSync(join(dir, "auth.json"))) {
      throw new Error(`${join(dir, "auth.json")} is a sign-in beside the gateway: move it away`);
    }
    writeFileSync(join(dir, "models.json"), readFileSync(models!), { mode: 0o600 });
  }
  writeSettings(dir);
  return dir;
}

/** A copy of the extension in a folder named by its content, so that a change to Churn leaves an open console's alone. */
function snapshotExtension(folder: string): string {
  const files = readdirSync(assetsDir).filter((name) => name.endsWith(".ts")).sort()
    .map((name) => [name, readFileSync(join(assetsDir, name), "utf8")] as const);
  const hash = createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 16);
  const dir = privateDir(join(folder, "snapshot", hash));
  for (const [name, text] of files) writeFileSync(join(dir, name), text, { mode: 0o600 });
  return dir;
}

/** `--continue` takes the newest session, so every one must be of this checkout. */
export function assertOwnSessions(sessions: string, repo: string): void {
  if (!existsSync(sessions)) return;
  for (const entry of readdirSync(sessions, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const file = join(entry.parentPath, entry.name);
    let header: { type?: unknown; cwd?: unknown } | undefined;
    try {
      header = JSON.parse(readFileSync(file, "utf8").split("\n", 1)[0]!);
    } catch {
      header = undefined;
    }
    if (header?.type !== "session" || typeof header.cwd !== "string" || canonical(header.cwd) !== repo) {
      throw new Error(`${file} is not a session of ${repo}: move it away, or open the console without --continue`);
    }
  }
}

/** An allow list, so that no credential of the caller's reaches Pi. */
function consoleEnvironment(bin: string, binding: Binding, token?: string): NodeJS.ProcessEnv {
  const base = piEnvironment();
  return {
    ...base,
    PATH: `${bin}${delimiter}${base.PATH}`,
    ...Object.fromEntries(
      Object.entries(process.env).filter(([name]) => /^(TERM|COLORTERM|TERM_PROGRAM|LC_.*)$/.test(name)),
    ),
    CHURN_CONSOLE: JSON.stringify(binding),
    ...(token !== undefined && { ANTHROPIC_AUTH_TOKEN: token }),
  };
}

export async function ownerConsole(dir = process.cwd(), options: { continue?: boolean } = {}): Promise<void> {
  if (["start", "stop", "status"].includes(dir)) {
    throw new Error(`\`churn console ${dir}\` is not a command yet; for a folder of that name, run \`churn console ./${dir}\``);
  }
  const { repo, config, id, account, home } = await driverProject(dir);
  assertInCheckout(dir, repo);
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("`churn console` needs a terminal on stdin and stdout");
  }
  assertGuardBuilt();

  const access = await consoleRoute(repo, config, account);
  const top = statePaths(process.env).top;
  const folder = privateDir(consoleFolder(top, repo));
  const sessions = privateDir(join(folder, "sessions"));
  if (options.continue) assertOwnSessions(sessions, repo);
  const agent = prepareAgentDir(folder, access);
  const snapshot = snapshotExtension(folder);

  const churn = statePaths(process.env).churn;
  writeShim(churn);
  const bound: Omit<Binding, "fingerprint"> = {
    repo,
    factory: id,
    account,
    side: config.side ?? null,
    route: access.route,
    config: configDir(),
    state: top,
    churn,
    sessions,
    snapshot,
    ...(!home && { factoryFile: join(repo, ".factory/factory.yaml") }),
    ...(access.models !== undefined && { models: [access.models, join(agent, "models.json")] }),
  };
  const env = consoleEnvironment(dirname(churn), { ...bound, fingerprint: "" }, access.token);
  env.CHURN_CONSOLE = JSON.stringify({ ...bound, fingerprint: fingerprint(bound, env.PATH) });

  const argv = [
    // Only tests set CHURN_PI.
    process.env.CHURN_PI ?? "pi",
    "--no-extensions", "-e", join(snapshot, "extension.ts"),
    "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-approve", "--offline",
    "--agent-dir", agent,
    "--session-dir", sessions,
    ...(access.route.kind === "none" ? [] : ["--model", access.route.model]),
    ...(options.continue ? ["--continue"] : []),
  ];
  process.chdir(repo);
  replaceProcess(argv, env);
}
