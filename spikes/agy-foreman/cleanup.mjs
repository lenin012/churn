// Removes only the conversations these scripts recorded. `--yes` to delete; without it, a dry run.
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { work } from "./lib.mjs";

const ids = [...new Set(readFileSync(join(work, "conversations.txt"), "utf8").split("\n").filter(Boolean))];
const clean = (flag) => execFileSync("agy", ["conversations", "clean", flag, ...ids], { encoding: "utf8" });
if (process.argv.includes("--yes")) {
  console.log(clean("--yes"));
  // `conversations clean` leaves each conversation's transcript folder behind.
  for (const id of ids) rmSync(join(homedir(), ".gemini/antigravity-cli/brain", id), { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
} else console.log(clean("--dry-run"));
