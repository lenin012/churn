import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ParseArgsOptionsConfig } from "node:util";

export interface Command {
  usage: string;
  options?: ParseArgsOptionsConfig;
  /** Gets the arguments as typed, for a command that hands them to another program. */
  raw?: boolean;
  run(input: Input): Promise<void>;
}

export interface Input {
  env: NodeJS.ProcessEnv;
  args: string[];
  flags: Record<string, unknown>;
}

export const configDir = (env: NodeJS.ProcessEnv) =>
  resolve(env.SF_CONFIG_DIR || join(env.HOME || homedir(), ".config/software-factories"));

/** The top of the checkout that holds `dir`, or `dir` itself outside git. Symlinks are resolved. */
export function checkout(dir = "."): string {
  try {
    const args = ["-C", dir, "rev-parse", "--show-toplevel"];
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).replace(/\n$/, "");
  } catch {
    return realpathSync(dir);
  }
}

export function required(value: string | undefined, usage: string): string {
  if (!value) throw new Error(`usage: sf ${usage}`);
  return value;
}

export const print = (text: string) => void process.stdout.write(`${text}\n`);
export const printJson = (value: unknown) => print(JSON.stringify(value));
