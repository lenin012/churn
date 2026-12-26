// Prints the breakdown of one test from the kept output of hooked runs.
//   node spikes/sf-tests/windows.mjs <results-dir>
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { analyse, printWindow, seconds } from "./analysis.mjs";
import { chosen } from "./chosen.mjs";

for (const r of JSON.parse(readFileSync(join(process.argv[2], "runs.json"), "utf8")).filter((r) => r.mode === "hooked")) {
  const data = analyse(r.out);
  const test = data.tests.find((t) => t.name === chosen[r.name] && t.b);
  console.log(`\n## ${r.name} pair ${r.pair}: ${chosen[r.name]}`);
  if (!test) {
    console.log("unresolved: the test has no window");
    continue;
  }
  console.log(`window ${seconds(test.b - test.a)} s of file ${r.file.toFixed(3)} s; node reports ${r.test?.toFixed(3)} s`);
  printWindow(data, test.a, test.b, 12);
}
