import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { statePaths } from "../src/index.ts";

export async function temporaryState(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "sf-journal-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  process.env.SF_STATE_DIR = join(directory, "state");
  process.env.SF_CONFIG_DIR = join(directory, "config");
  return statePaths(process.env);
}
