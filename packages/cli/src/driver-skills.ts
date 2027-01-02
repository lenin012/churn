// The skills that a project declares for its Claude Code driver, as a plugin outside the checkout (ADR 0156).
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Follows links, because Claude Code refuses a plugin part that links out of the plugin. */
function copy(from: string, to: string, above: string[]) {
  const real = realpathSync(from);
  const stat = statSync(real);
  if (stat.isFile()) return copyFileSync(real, to);
  // Also a pipe or a socket, which a copy could wait on for ever.
  if (!stat.isDirectory() || above.includes(real)) throw new Error("not a file or a folder of its own");
  mkdirSync(to);
  for (const name of readdirSync(real)) {
    if (name !== ".git") copy(join(real, name), join(to, name), [...above, real]);
  }
}

/**
 * The plugin folder with a fresh copy of each skill, or nothing without skills. Its path stays the same, so that skill
 * paths in a resumed transcript stay valid, and its name, `project`, is what Claude Code calls the plugin.
 */
export function prepareDriverSkills(skills: string[] | undefined, root: string): string | undefined {
  if (!skills?.length) return undefined;
  const target = join(root, "driver", "project");
  let temporary: string | undefined;
  let failed = "the driver skills cannot be copied";
  try {
    mkdirSync(dirname(target), { recursive: true });
    temporary = mkdtempSync(`${target}-`);
    mkdirSync(join(temporary, "skills"));
    for (const skill of skills) {
      failed = `the driver skill ${JSON.stringify(basename(skill))} cannot be copied`;
      copy(skill, join(temporary, "skills", basename(skill)), []);
    }
    failed = "the driver skills cannot be copied";
    rmSync(target, { recursive: true, force: true });
    renameSync(temporary, target);
  } catch {
    if (temporary !== undefined) rmSync(temporary, { recursive: true, force: true });
    // The filesystem error names paths.
    throw new Error(failed);
  }
  return target;
}
