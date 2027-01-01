import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { HcDriver, HcEvent, HcTerminal } from "@churn/contracts";
import { createHcDriver } from "../../src/index.ts";
import { hcDriverCases } from "../support/driver-contract.ts";

const report = (body: string) => `printf '\\033]7501;${body}\\033\\\\'`;
const program = [
  "trap 'echo interrupted' INT",
  "echo earlier; i=0; while [ $i -lt 500 ]; do echo filler; i=$((i + 1)); done; echo ready",
  "while IFS= read -r input; do",
  "case \"$input\" in",
  `working) ${report("state=working")} ;;`,
  `blocked) ${report("state=blocked:kind=permission:msg=aGVsbG8=")} ;;`,
  "finish) exit 0 ;;",
  "g) echo key-response ;;",
  "*) echo \"input:$input\" ;;",
  "esac; done",
].join("\n");

for (const contract of hcDriverCases) {
  test(`real hc: ${contract.name}`, async (t) => {
    const id = randomBytes(8).toString("hex");
    const dir = realpathSync(mkdtempSync("/tmp/sfs-"));
    const env = { ...process.env };
    for (const name of Object.keys(env)) if (/^(HC_|SF_|XDG_|CHURN_)/.test(name)) delete env[name];
    Object.assign(env, { HOME: join(dir, "h"), HC_SESSION: `sfs${id.slice(0, 6)}`, CHURN_STATE_DIR: join(dir, "state"), CHURN_CONFIG_DIR: join(dir, "config") });
    mkdirSync(env.HOME!);
    const localHc = join(homedir(), ".local", "bin", "hc");
    const hcCommand = [existsSync(localHc) ? localHc : "hc", "connect"];
    const raw = createHcDriver({ env, command: hcCommand });
    const cleanup = createHcDriver({ env, command: hcCommand });
    const labels = { "churn.test": id };
    const subscriptions = new Set<AbortController>();
    const cancelled = new AbortController();
    const deadline = async <T>(promise: Promise<T>, operation: string): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([promise, new Promise<never>((_, reject) => {
          timer = setTimeout(() => { cancelled.abort(); for (const sub of subscriptions) sub.abort(); void raw.close(); reject(new Error(`${contract.name}: ${operation} timed out`)); }, operation === "contract case" ? 20000 : 10000);
        })]);
      } finally { if (timer) clearTimeout(timer); }
    };
    t.after(async () => {
      for (const abort of subscriptions) abort.abort();
      try {
        await deadline((async () => {
          for (const terminal of await cleanup.list(labels, { all: true })) {
            if (terminal.state !== "finished") await cleanup.kill(terminal.address);
            await cleanup.rm(terminal.address);
          }
        })(), "cleanup terminals");
      } finally {
        await deadline(Promise.all([raw.close(), cleanup.close()]).then(() => {}), "close connections");
        try { execFileSync(hcCommand[0]!, ["server", "stop"], { env, stdio: "ignore", timeout: 10000 }); } catch { /* No server may have started. */ }
        rmSync(dir, { recursive: true, force: true });
      }
    });
    const driver: HcDriver = {
      ...raw,
      events(filter, signal) {
        const abort = new AbortController();
        subscriptions.add(abort);
        if (signal.aborted) abort.abort();
        else signal.addEventListener("abort", () => abort.abort(), { once: true });
        const iterator = raw.events(filter, abort.signal)[Symbol.asyncIterator]();
        return { [Symbol.asyncIterator]() { return {
          next: () => deadline(iterator.next(), "event read"),
          async return(): Promise<IteratorResult<HcEvent>> { abort.abort(); return iterator.return ? iterator.return() : { done: true, value: undefined }; },
        }; } };
      },
    };
    const until = async (address: string, condition: (terminal: HcTerminal, output: string) => boolean, description: string) => {
      await deadline((async () => {
        while (!cancelled.signal.aborted) {
          const terminal = await raw.get(address);
          if (cancelled.signal.aborted) return;
          if (terminal && condition(terminal, await raw.read(address, 0))) return;
          await sleep(50, undefined, { signal: cancelled.signal });
        }
      })(), description);
    };
    const command = async (address: string, text: string) => raw.keys(address, [...text, "enter"]);
    await deadline(contract.run({
      driver,
      request(name, form, keep) {
        return { name: `c-${id.slice(0, 6)}-${name}`, cwd: dir, labels, env: {}, command: "line" in form ? { line: `echo line-command\n${program}` } : { argv: ["/bin/sh", "-c", `echo argv-command\n${program}`] }, ...(keep && { keep }) };
      },
      async ready(address) { await until(address, (_, output) => output.includes("ready"), "readiness"); },
      async working(address) { await command(address, "working"); await until(address, (terminal) => terminal.status?.state === "working", "working status"); },
      async blocked(address) { await command(address, "blocked"); await until(address, (terminal) => terminal.status?.state === "blocked", "blocked status"); },
      async finished(address) { await command(address, "finish"); await until(address, (terminal) => terminal.state === "finished", "finish"); },
      async input(address, text) { await until(address, (_, output) => output.includes(`input:${text}`), "input response"); },
      async keyResponse(address) { await until(address, (_, output) => output.includes("key-response"), "key response"); },
      async interrupted(address) { await until(address, (_, output) => output.includes("interrupted"), "interrupt response"); },
    }), "contract case");
  });
}
