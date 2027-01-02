import assert from "node:assert/strict";
import type { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import type { Role } from "@churn/contracts";
import { statePaths } from "@churn/journal";
import type { ForemanContext } from "../../src/foreman.ts";
import { isolation, runPi, type PiUse } from "../../src/pi.ts";

test("each foreman invocation starts fresh and records its own output and usage", async () => {
  const state = mkdtempSync(join(tmpdir(), "churn-foreman-session-"));
  try {
    const paths = statePaths({ CHURN_STATE_DIR: state });
    const context: ForemanContext = { state, order: "order", slug: "asks", event: "event", wakePid: process.pid, repo: "/repo", run: "run", roles: {}, attempts: 1, workers: 1, merge: false };
    const role = { instructions: "instructions", harness: { type: "pi", model: "example/model" } } as Role;
    const foreman = join(paths.order(context.slug), "foreman");
    mkdirSync(foreman, { recursive: true });
    const legacy = join(foreman, `${context.slug}.stand-in.json`);
    const canary = '[{"legacy":"untouched"}]\n';
    writeFileSync(legacy, canary);
    const launches: string[][] = [];
    const uses: PiUse[] = [];
    const launch = ((_command: string, args: readonly string[], options: { env: Record<string, string>; stdio: unknown }) => {
      const actual = args as string[];
      launches.push(actual);
      const value = (flag: string) => actual[actual.indexOf(flag) + 1]!;
      const session = join(value("--session-dir"), `${value("--session-id")}.stand-in.json`);
      assert.deepEqual(readdirSync(value("--session-dir")), []);
      assert.equal(existsSync(session), false);
      writeFileSync(session, "history");
      assert.deepEqual(JSON.parse(options!.env!.CHURN_FOREMAN!), context);
      const n = launches.length;
      const message = { role: "assistant", provider: "example", model: "model", content: [{ type: "text", text: `answer ${n}` }], stopReason: n === 1 ? "stop" : "error", ...(n === 2 && { errorMessage: "model failed" }), usage: { input: n, cacheRead: n + 1, cacheWrite: n + 2, output: n + 3 } };
      writeSync((options!.stdio as number[])[1]!, JSON.stringify({ type: "message_end", message }) + "\n");
      const child = Object.assign(new EventEmitter(), { stderr: new PassThrough(), kill: () => true });
      queueMicrotask(() => child.emit("close", 0, null));
      return child;
    }) as unknown as typeof spawn;
    const prompt = "the durable prompt";
    const options = { launch, record: (use: PiUse) => uses.push(use) };
    assert.equal(await runPi(role, context, paths, prompt, options), "answer 1");
    await assert.rejects(runPi(role, context, paths, prompt, options), /model failed/);
    const value = (args: string[], flag: string) => args[args.indexOf(flag) + 1]!;
    assert.notEqual(value(launches[0]!, "--session-id"), value(launches[1]!, "--session-id"));
    for (const args of launches) {
      assert.equal(args.at(-1), prompt);
      const expected = isolation(value(args, "-e"), ["add_task", "start_attempt", "block", "feedback"]);
      assert.deepEqual(args.slice(0, expected.length), expected);
      assert.equal(value(args, "--session-dir"), join(foreman, "sessions", value(args, "--session-id")));
    }
    assert.equal(readFileSync(legacy, "utf8"), canary);
    const files = readdirSync(join(foreman, "runs"));
    assert.equal(files.length, 2);
    for (const args of launches) assert.ok(files.some((file) => file.endsWith(`${value(args, "--session-id")}.jsonl`)));
    assert.deepEqual(files.map((file) => JSON.parse(readFileSync(join(foreman, "runs", file), "utf8")).message.content[0].text).sort(), ["answer 1", "answer 2"]);
    assert.equal(uses.length, 2);
    assert.deepEqual(uses.map((use) => use.tokens), [
      { input: 1, cacheRead: 2, cacheCreation: 3, output: 4 },
      { input: 2, cacheRead: 3, cacheCreation: 4, output: 5 },
    ]);
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});
