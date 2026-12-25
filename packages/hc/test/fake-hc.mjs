// Stands in for `hc connect`. argv[2] is a directory: script.json holds what each
// successive subscription sends ("exit" ends the process), calls are logged to calls.jsonl,
// and each start's HC_SESSION and PATH to starts.jsonl.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const dir = process.argv[2];
const { HC_SESSION, PATH } = process.env;
appendFileSync(`${dir}/starts.jsonl`, JSON.stringify({ HC_SESSION, PATH }) + "\n");
const print = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const fail = (id, kind) => print({ id, error: { code: -32000, message: kind, data: { kind } } });

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "events.subscribe") {
    let count = 0;
    try {
      count = Number(readFileSync(`${dir}/count`, "utf8"));
    } catch {}
    writeFileSync(`${dir}/count`, String(count + 1));
    const script = JSON.parse(readFileSync(`${dir}/script.json`, "utf8"));
    for (const message of script[count] ?? []) {
      if (message === "exit") process.stdout.write("", () => process.exit(0));
      else print(message.result ? { id, ...message } : message);
    }
    return;
  }
  appendFileSync(`${dir}/calls.jsonl`, JSON.stringify({ method, params }) + "\n");
  // A terminal named "slow" is still live when kill returns, and finished at the next get.
  const state = params.terminal === "slow" && method === "terminal.kill" ? "live" : "finished";
  if (params.terminal === "die") process.exit(1);
  else if (params.terminal === "gone") fail(id, "not_found");
  else if (params.terminal === "asking") fail(id, "blocked");
  else print({ id, result: { address: "t1", turn: 2, outcome: "stopped", status: null, state } });
});
