import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { statePaths } from "@sf/journal";
import { connect, daemonPid, HOW_TO_START } from "./client.ts";
import { configDir, print, printJson, type Command } from "./context.ts";

const LABEL = "com.software-factories.daemon";
const LOG_LINES = 200;
const cli = fileURLToPath(new URL("main.ts", import.meta.url));

const xml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** The LaunchAgent of ADR 0016. launchd does not load the shell profile, so `PATH` is written out. */
export function launchAgent({ node, script, log, env }: { node: string; script: string; log: string; env: Record<string, string> }): string {
  const string = (text: string) => `<string>${xml(text)}</string>`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    `  <key>Label</key>${string(LABEL)}`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    ...[node, script, "daemon", "run"].map((argument) => `    ${string(argument)}`),
    "  </array>",
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    ...Object.entries(env).map(([name, value]) => `    <key>${xml(name)}</key>${string(value)}`),
    "  </dict>",
    "  <key>RunAtLoad</key><true/>",
    "  <key>KeepAlive</key><true/>",
    `  <key>StandardOutPath</key>${string(log)}`,
    `  <key>StandardErrorPath</key>${string(log)}`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

const agentPath = (env: NodeJS.ProcessEnv) => join(env.HOME || homedir(), "Library/LaunchAgents", `${LABEL}.plist`);
const domain = () => `gui/${process.getuid!()}`;

/** Unloading an agent that is not loaded fails, and that is fine. */
function bootout() {
  try {
    execFileSync("launchctl", ["bootout", `${domain()}/${LABEL}`], { stdio: "ignore" });
  } catch {}
}

export const daemonCommands: Record<string, Command> = {
  "daemon run": {
    usage: "daemon run",
    async run({ env }) {
      // Loaded here, so that `sf report` does not load the engine.
      const { startDaemon } = await import("@sf/daemon/main");
      const daemon = await startDaemon({ env, cli }).catch((error: Error) => {
        // What had started would keep the process alive.
        process.stderr.write(`sf: ${error.message}\n`);
        process.exit(1);
      });
      for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => void daemon.stop().then(() => process.exit(0)));
      print(`sf: the daemon listens on http://127.0.0.1:${daemon.port}`);
    },
  },

  "daemon install": {
    usage: "daemon install [--print]",
    options: { print: { type: "boolean" } },
    async run({ env, flags }) {
      const paths = statePaths(env);
      const root = resolve(paths.root);
      if (/\s/.test(root)) throw new Error(`the state directory must not have a space in its path: ${root}`);
      const plist = launchAgent({
        node: process.execPath,
        script: cli,
        log: resolve(paths.log),
        env: {
          PATH: env.PATH ?? "",
          SF_STATE_DIR: root,
          SF_CONFIG_DIR: configDir(env),
          ...(env.HC_SESSION ? { HC_SESSION: env.HC_SESSION } : {}),
        },
      });
      if (flags.print) return void process.stdout.write(plist);

      const path = agentPath(env);
      await mkdir(root, { recursive: true, mode: 0o700 });
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, plist);
      bootout();
      execFileSync("launchctl", ["bootstrap", domain(), path], { stdio: "inherit" });
      print(`sf: installed ${path} and started the daemon`);
    },
  },

  "daemon uninstall": {
    usage: "daemon uninstall",
    async run({ env }) {
      bootout();
      await rm(agentPath(env), { force: true });
      print("sf: uninstalled the daemon");
    },
  },

  "daemon status": {
    usage: "daemon status [--json]",
    options: { json: { type: "boolean" } },
    async run({ env, flags }) {
      const pid = await daemonPid(env);
      const daemon = pid ? await connect(env) : undefined;
      const answers = await daemon?.request("/api/state").then(
        () => true,
        () => false,
      );
      if (!answers) process.exitCode = 1;
      if (flags.json) return printJson({ running: Boolean(pid), answers: Boolean(answers), pid: pid ?? null, url: daemon?.url ?? null });
      if (!pid) return print(`sf: the daemon is not running. ${HOW_TO_START}`);
      print(answers ? `sf: running, pid ${pid}, ${daemon!.url}` : `sf: pid ${pid} does not answer on ${daemon!.url}`);
    },
  },

  "daemon pid": {
    usage: "daemon pid [--json]",
    options: { json: { type: "boolean" } },
    async run({ env, flags }) {
      const pid = await daemonPid(env);
      if (!pid) throw new Error(`the daemon is not running. ${HOW_TO_START}`);
      if (flags.json) return printJson({ pid });
      print(String(pid));
    },
  },

  "daemon logs": {
    usage: "daemon logs [--json]",
    options: { json: { type: "boolean" } },
    async run({ env, flags }) {
      const path = statePaths(env).log;
      const content = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        throw new Error(`there is no log at ${path}; only the installed daemon writes one`);
      });
      const lines = content.trimEnd().split("\n").slice(-LOG_LINES);
      if (flags.json) return printJson({ path, lines });
      print(lines.join("\n"));
    },
  },
};
