// The design check of Churn Studio (herdr-app/DESIGN.md): no new raw color in the views. Run it inside the repository:
//   node herdr-app/test/check-layout.mjs
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const NO_COLOR = "#00000000";

const git = (...args) =>
  execFileSync("git", ["-c", "core.quotePath=false", ...args], { encoding: "utf8", maxBuffer: Infinity, stdio: "pipe" });
const root = git("rev-parse", "--show-toplevel").trim();

const hasMain = () => {
  try {
    git("rev-parse", "--verify", "--quiet", "main^{commit}");
    return true;
  } catch {
    return false;
  }
};

/**
 * The lines of Studio code added since the merge base with main, uncommitted and untracked ones too.
 * A copy with no main, such as a runtime release, is one commit with no branch work: only the latter two count.
 */
function addedLines() {
  const isView = (file) => file.endsWith(".js") && !file.endsWith(".test.js");
  const added = [];
  const base = hasMain() ? git("merge-base", "HEAD", "main").trim() : "HEAD";
  const diff = git("diff", "--unified=0", "--no-color", "--no-ext-diff", "--no-textconv", "--find-renames",
    "--src-prefix=a/", "--dst-prefix=b/", base, "--", ":(top)herdr-app/mods");
  let file, line, hunk = false;
  for (const text of diff.split("\n")) {
    if (text.startsWith("diff --git ")) hunk = false;
    else if (text.startsWith("@@")) {
      hunk = true;
      line = Number(/\+(\d+)/.exec(text)[1]);
    } else if (!hunk && text.startsWith("+++ ")) file = text.slice(6).replace(/\t$/, "");
    else if (hunk && text.startsWith("+")) added.push({ file, line: line++, text: text.slice(1) });
  }
  const untracked = git("ls-files", "--others", "--exclude-standard", "--full-name", "-z", "--", ":(top)herdr-app/mods");
  for (const file of untracked.split("\0").filter(Boolean)) {
    readFileSync(join(root, file), "utf8").split("\n").forEach((text, i) => added.push({ file, line: i + 1, text }));
  }
  return added.filter(({ file }) => isView(file));
}

function rawColors() {
  return addedLines()
    .filter(({ text }) => !text.trimStart().startsWith("//"))
    .flatMap(({ file, line, text }) =>
      [...text.matchAll(/["'`](#[0-9a-fA-F]{3,8})["'`]/g)]
        .filter(([, color]) => color !== NO_COLOR)
        .map(([, color]) => `${file}:${line}: raw color ${color}; take it from theme()`));
}

try {
  if (process.argv.length > 2) throw new Error("usage: check-layout.mjs, which takes no argument");
  const problems = rawColors();
  if (problems.length) throw new Error(problems.join("\n"));
  console.log("The layout check passed.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
