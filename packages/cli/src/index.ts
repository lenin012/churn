import { parseArgs } from "node:util";
import type { Command } from "./context.ts";
import { daemonCommands } from "./daemon.ts";
import { factoryCommands } from "./factory.ts";
import { itemCommands } from "./items.ts";

export { launchAgent } from "./daemon.ts";

export const commands: Record<string, Command> = { ...factoryCommands, ...itemCommands, ...daemonCommands };

const usage = () => ["usage:", ...Object.values(commands).map((command) => `  sf ${command.usage}`)].join("\n");

/** Runs one `sf` command line and sets the exit code. */
export async function run(argv: string[], env: NodeJS.ProcessEnv): Promise<void> {
  const words = argv[0] === "daemon" ? 2 : 1;
  const name = argv.slice(0, words).join(" ");
  try {
    // ADR 0022: a worker may only report. This comes first, so it covers every command, new ones too.
    if (env.SF_WORKER !== undefined && name !== "report") {
      throw new Error("a worker may only run `sf report`; everything else is the owner's");
    }
    if (["", "help", "--help", "-h"].includes(name)) return void process.stdout.write(`${usage()}\n`);
    if (!Object.hasOwn(commands, name)) throw new Error(`there is no command "${name}"\n${usage()}`);

    const command = commands[name]!;
    const rest = argv.slice(words);
    // What follows the first "--" of a raw command is another program's, and is not parsed.
    const split = command.raw ? rest.indexOf("--") : -1;
    const { values, positionals } = parseArgs({
      args: split < 0 ? rest : rest.slice(0, split),
      options: command.options ?? {},
      allowPositionals: !command.raw,
    });
    const args = split < 0 ? positionals : rest.slice(split + 1);
    await command.run({ env, flags: values, args });
  } catch (error) {
    process.stderr.write(`sf: ${(error as Error).message}\n`);
    process.exitCode = 1;
  }
}
