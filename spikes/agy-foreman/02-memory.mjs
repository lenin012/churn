// Also the five timed runs for the stronger model. `node 02-memory.mjs [model]`
import { decide, median, workspace } from "./lib.mjs";

const model = process.argv[2] ?? "claude-sonnet-5-5-low";
const ask = "Event: the owner asks for the codeword. Use move block and put the codeword, or 'unknown', in reason.";
const times = [];
function run(dir, prompt, extra) {
  const r = decide(dir, prompt, extra, model);
  times.push(r.ms);
  console.log(JSON.stringify({ id: r.out.conversation_id, num_turns: r.out.num_turns, decision: r.out.structured_output, usage: r.out.usage, error: r.out.error }));
  return r.out.conversation_id;
}
const a = workspace("memory-a");
const b = workspace("memory-b");
const first = run(a, "Remember: the codeword is HERON. Event: nothing is waiting.");
run(b, "Remember: the codeword is OTTER. Event: nothing is waiting.");
console.log("\n-- --continue in directory A, although B's conversation is newer");
run(a, ask, ["--continue"]);
console.log("\n-- resume A's conversation by id, from directory B");
run(b, ask, ["--conversation", first]);
console.log("\n-- --continue in a directory with no conversation");
run(workspace("memory-c"), ask, ["--continue"]);
console.log(`\n${model} median wall ms: ${median(times)} (${times.join(", ")})`);
