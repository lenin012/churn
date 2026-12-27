// Starts one sleeping terminal labelled churn.test=<argv[2]>, prints its address, and exits.
import { createHcDriver } from "../src/index.ts";

const id = process.argv[2];
const hc = createHcDriver();
const terminal = await hc.run({
  name: `sft-${id}-orphan`,
  cwd: import.meta.dirname,
  labels: { "churn.test": id },
  command: { argv: ["sleep", "60"] },
  env: {},
});
console.log(terminal.address);
await hc.close();
