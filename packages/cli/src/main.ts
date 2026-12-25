#!/usr/bin/env node
import { run } from "./index.ts";

await run(process.argv.slice(2), process.env);
