// Prepare the owner's interactive Codex launch without writing or replacing this process.
import { spawnSync } from "node:child_process";
import { isAbsolute } from "node:path";
import { codexHome, codexProblem, launchEnvironment } from "@churn/agents";
import type { UserConfig } from "@churn/contracts";

type Environment = NodeJS.ProcessEnv;

function signedIn(env: Environment): boolean {
  try {
    const result = spawnSync("codex", ["login", "status"], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return result.status === 0 && [result.stdout, result.stderr].some((output) => output.trim() === "Logged in using ChatGPT");
  } catch {
    return false;
  }
}

export function prepareCodexDriver(input: {
  repo: string; config: UserConfig; account: string; churn: string; instructions: string; args: string[];
  inherited?: Environment;
}, dependencies: { problem?: typeof codexProblem; signedIn?: (env: Environment) => boolean } = {}) {
  const { repo, config, account, churn, instructions, args } = input;
  if (config.side === "work") throw new Error("Codex does not run on a work installation");
  if (args.length) throw new Error("Codex driver does not take passthrough arguments");
  if (!isAbsolute(repo) || !isAbsolute(churn)) throw new Error("Codex driver requires absolute repository and Churn paths");

  // Account secrets and provider variables are not credentials for the subscription route.
  const selected = config.accounts[account];
  const safeConfig = selected ? { ...config, accounts: { ...config.accounts, [account]: {
    ...selected, secretEnv: {}, env: Object.fromEntries(Object.entries(selected.env)
      .filter(([name]) => !/^(OPENAI_|CODEX_)/.test(name) || name === "CODEX_HOME")),
  } } } : config;
  const env = launchEnvironment(safeConfig, { account, secrets: [], harness: "codex" }, input.inherited, { dir: repo });
  delete env.CHURN_WORKER;
  env.CHURN_DRIVER = "1";
  env.CODEX_HOME = codexHome(env);
  const problem = (dependencies.problem ?? codexProblem)(config.side, env);
  if (problem) throw new Error(problem);
  if (!(dependencies.signedIn ?? signedIn)(env)) throw new Error("Codex requires a ChatGPT sign-in in the selected Codex home");
  const settings = [
    `mcp_servers.churn.command=${JSON.stringify(churn)}`,
    `mcp_servers.churn.args=${JSON.stringify(["driver-mcp", "--repo", repo])}`,
    `developer_instructions=${JSON.stringify(instructions)}`,
  ];
  return {
    argv: ["codex", "--cd", repo, ...(config.driver?.codexModel ? ["--model", config.driver.codexModel] : []),
      ...settings.flatMap((setting) => ["-c", setting])],
    env,
  };
}
