// No model calls. The Claude models were also run for real by 02-memory.mjs.
import { execFileSync } from "node:child_process";

for (const args of [["models"], ["usage"]]) console.log(`$ agy ${args[0]}\n${execFileSync("agy", args, { encoding: "utf8" })}`);
