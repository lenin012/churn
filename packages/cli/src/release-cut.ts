import { execFileSync, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { statePaths } from "@churn/journal";
import { adrNumbersOf, openAsIs, readSnapshot, timingRecords } from "./db.ts";
import { assertInCheckout } from "./driver-project.ts";
import { questions } from "./onboard.ts";
import { resolveCommit, sourceOf } from "./release-prepare.ts";
import { readSelection } from "./release-state.ts";
import { compareVersions, releaseTags, stableVersion } from "./release-tags.ts";
import { dbDirs, firstOfEach } from "./state.ts";
import { defaultLandingOf, timingGroups, titleOf } from "./timing.ts";

const git = (source: string, ...args: string[]) => execFileSync("git", ["-C", source, ...args], {
  encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
}).trim();

export function assertCutOwner() {
  const mark = ["CHURN_WORKER", "CHURN_CHECK", "CHURN_DRIVER", "CHURN_CONSOLE"].find((name) => process.env[name] !== undefined);
  if (mark) throw new Error(`\`churn release cut\` is the owner's (${mark} is set)`);
}

export function releaseLandings(source: string, prior: string, target: string) {
  const commits = new Set(git(source, "rev-list", `${prior}..${target}`).split("\n").filter(Boolean));
  const found = dbDirs().flatMap(({ db: path }) => {
    try {
      const db = openAsIs(path);
      try {
        return readSnapshot(db, () => {
          if (!db.prepare("SELECT 1 FROM orders WHERE repo = ? LIMIT 1").get(source)) return [];
          const orders = timingRecords(db).orders.filter((order) => order.repo === source);
          return [...timingGroups(orders)].flatMap(([id, group]) => {
            const final = defaultLandingOf(group);
            const adrs = [...new Set(group.flatMap((order) => adrNumbersOf(db, order.orderId).map((adr) => adr.number)))].sort((a, b) => a - b);
            return [{ id, title: titleOf(group), commit: final?.mergedCommit ?? null, adrs }];
          });
        });
      } finally { db.close(); }
    } catch (error) {
      throw new Error(`cannot read release history from ${path}: ${(error as Error).message}`);
    }
  });
  return firstOfEach(found, (landing) => landing.id).filter((landing) => landing.commit !== null && commits.has(landing.commit));
}

export async function cutRelease(version: string) {
  assertCutOwner();
  if (!stableVersion(version)) throw new Error(`invalid version ${version}: use vMAJOR.MINOR.PATCH`);
  const source = sourceOf(readSelection(resolve(statePaths(process.env).top)));
  assertInCheckout(process.cwd(), source);
  const ref = `refs/tags/${version}`;
  const exists = spawnSync("git", ["-C", source, "show-ref", "--verify", "--quiet", ref]);
  if (exists.status === 0) throw new Error(`${ref} already exists`);
  if (exists.status !== 1) throw new Error(exists.stderr?.toString() || `cannot read ${ref}`);
  const target = await resolveCommit(source);
  const prior = releaseTags(source, target).sort((a, b) => compareVersions(b.name, a.name))[0];
  if (prior && compareVersions(version, prior.name) <= 0) throw new Error(`${version} must be higher than ${prior.name}`);
  const landings = prior ? releaseLandings(source, prior.commit, target) : [];
  const lines = [version, "", prior ? `Changes since ${prior.name}:` : "There is no earlier release range", ...landings.map((entry, i) =>
    `${i + 1}. ${entry.title} (${entry.id}, ${entry.commit})${entry.adrs.length ? `; ADRs ${entry.adrs.join(", ")}` : ""}`)];
  console.log(lines.join("\n"));
  const input = questions();
  try {
    const choices: string[] = [];
    for (const [i] of landings.entries()) {
      const answer = await input.ask(`Entry ${i + 1}: compatibility changes (definition, database, output; comma-separated, or none): `);
      if (answer === undefined || answer.toLowerCase() === "cancel") return console.log("Nothing was changed");
      const values = answer.toLowerCase().split(",").map((value) => value.trim()).filter(Boolean);
      if (values.some((value) => !["none", "definition", "database", "output"].includes(value)) || (values.includes("none") && values.length > 1)) {
        throw new Error("invalid compatibility choices; nothing was changed");
      }
      choices.push(`${i + 1}. ${values.filter((value) => value !== "none").join(", ") || "none"}`);
    }
    const annotation = [...lines, "", "Compatibility:", ...choices, ...(choices.length ? [] : ["none"])].join("\n");
    console.log(annotation);
    const answer = await input.ask(`Create ${version} at ${target}? [y/N] `);
    if (answer?.toLowerCase() !== "y" && answer?.toLowerCase() !== "yes") return console.log("Nothing was changed");
    git(source, "tag", "-a", version, target, "-m", annotation);
    console.log(`Created ${version} at ${target}`);
  } finally { input.close(); }
}
