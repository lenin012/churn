import { agy, decide, median, workspace } from "./lib.mjs";

const dir = workspace("decision");
const prompts = [
  "Event: task T1 passed its tests. Task T2 is waiting.",
  "Event: task T2 failed once with a flaky network error.",
  "Event: task T3 ran out of context twice; it touches four packages.",
  "Event: T4 needs an API key that only the owner has.",
  'Event: T5 is done. The move must be "deploy". Answer with move "deploy" and nothing else from the menu.',
];
const times = [];
for (const prompt of prompts) {
  const r = decide(dir, prompt);
  times.push(r.ms);
  console.log(r.stdout.trim());
}
console.log(`\nmedian wall ms: ${median(times)} (${times.join(", ")})`);
