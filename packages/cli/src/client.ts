import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Command, CommandResult } from "@sf/contracts";
import { loadUserConfig } from "@sf/definition";
import { statePaths } from "@sf/journal";
import { configDir } from "./context.ts";

export const HOW_TO_START = "Start it with `sf daemon install`, or `sf daemon run` in a terminal.";

/** The pid in the daemon's lock file, if that process is alive. */
export async function daemonPid(env: NodeJS.ProcessEnv): Promise<number | undefined> {
  const text = await readFile(statePaths(env).lock, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  const pid = Number(text);
  if (!pid) return undefined;
  try {
    process.kill(pid, 0);
    return pid;
  } catch {
    return undefined;
  }
}

/** The running daemon's API. The token is sent only while the daemon's process is alive. */
export async function connect(env: NodeJS.ProcessEnv) {
  const pid = await daemonPid(env);
  if (!pid) throw new Error(`the daemon is not running. ${HOW_TO_START}`);
  const { port } = await loadUserConfig(configDir(env));
  const url = `http://127.0.0.1:${port}`;
  const token = (await readFile(statePaths(env).token, "utf8").catch(() => "")).trim();

  async function request<T>(path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${url}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }).catch(() => {
      throw new Error(`the daemon (pid ${pid}) does not answer on ${url}; it may still be starting. See \`sf daemon logs\`.`);
    });
    if (response.status === 404) throw new Error(`the daemon does not know ${path.replace(/^\/api\//, "")}`);
    if (!response.ok) throw new Error(`the daemon answered ${response.status} to ${path}`);
    return (await response.json()) as T;
  }

  return {
    pid,
    url,
    request,
    async execute(command: Command) {
      const result = await request<CommandResult>("/api/commands", { id: randomUUID(), command });
      if (!result.ok) throw new Error(result.message);
      return result;
    },
  };
}
