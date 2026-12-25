import { chmod, rename, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { directorySource, loadDefinition } from "@sf/definition";
import { openEngine } from "@sf/engine";
import { acquireLock, ensureToken, statePaths, writeFileAtomic } from "@sf/journal";
import { createContext, createEffects, createViews, startSupervisor, type RuntimeOptions } from "./runtime/index.ts";
import { startServer } from "./server/index.ts";

export interface DaemonOptions extends RuntimeOptions {
  /** The entry script of the `sf` command, which `<state>/bin/sf` runs. */
  cli: string;
}

const webDir = fileURLToPath(new URL("../../web/dist", import.meta.url));

const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** `<state>/bin/sf`: finds the daemon's directories whatever environment it is called with (ADR 0022). */
async function writeSf(path: string, env: { SF_STATE_DIR: string; SF_CONFIG_DIR: string }, cli: string) {
  const script = [
    "#!/bin/sh",
    ...Object.entries(env).map(([name, value]) => `export ${name}=${quoted(value)}`),
    `exec ${quoted(process.execPath)} ${quoted(cli)} "$@"`,
    "",
  ].join("\n");
  // Made executable before it takes its place, because a worker may be about to run it.
  await writeFileAtomic(`${path}.new`, script);
  await chmod(`${path}.new`, 0o700);
  await rename(`${path}.new`, path);
}

/** Starts the daemon in the order of ADR 0016. It accepts requests when this returns. */
export async function startDaemon({ cli, ...options }: DaemonOptions) {
  const dirs = {
    SF_STATE_DIR: resolve(statePaths(options.env).root),
    SF_CONFIG_DIR: resolve(options.env.SF_CONFIG_DIR || join(options.env.HOME || homedir(), ".config/software-factories")),
  };
  if (/\s/.test(dirs.SF_STATE_DIR)) {
    throw new Error(`the state directory must not have a space in its path, because workers could not report: ${dirs.SF_STATE_DIR}`);
  }

  const context = createContext({ ...options, env: { ...options.env, ...dirs } });
  const release = await acquireLock(context.paths);
  await writeSf(context.paths.sf, dirs, cli);
  const user = await context.config();

  const effects = createEffects(context, () => engine);
  const engine = await openEngine({ file: context.paths.database, effects, now: Date.now, maxWorkers: user.maxWorkers });
  for (const { path } of user.factories) {
    const loaded = await loadDefinition(directorySource(path));
    if (loaded.ok) await engine.registerFactory(loaded.definition.id);
    else context.log(`${path}: .factory/ has errors; see \`sf validate\``);
  }

  // `working` is not called before the server has a listener, and by then the supervisor exists.
  const views = createViews(context, engine, () => supervisor.working());
  const supervisor = await startSupervisor(context, engine, effects, () => views.refresh());

  if (!(await stat(webDir).catch(() => undefined))) context.log(`the web app is not built: ${webDir} is missing`);
  const token = await ensureToken(context.paths);
  const server = await startServer({ engine, journal: context.journal, views, webDir, token, port: user.port });

  return {
    port: server.port,
    async stop() {
      await server.close();
      views.close();
      await supervisor.close();
      await engine.close();
      await context.hc.close();
      await release();
    },
  };
}
