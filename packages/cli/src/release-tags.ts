import { execFileSync } from "node:child_process";
import { resolveCommit } from "./release-prepare.ts";

export interface ReleaseTag {
  name: string;
  commit: string;
  annotation: string | null;
}

export function stableVersion(name: string): [bigint, bigint, bigint] | undefined {
  const match = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(name);
  return match ? [BigInt(match[1]!), BigInt(match[2]!), BigInt(match[3]!)] : undefined;
}

export function compareVersions(a: string, b: string): number {
  const left = stableVersion(a);
  const right = stableVersion(b);
  if (!left || !right) throw new Error("invalid stable version");
  for (let i = 0; i < 3; i++) {
    if (left[i]! !== right[i]!) return left[i]! < right[i]! ? -1 : 1;
  }
  return 0;
}

const git = (source: string, ...args: string[]) => execFileSync("git", ["-C", source, ...args], {
  encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
});

/** The object and peeled commit are taken together from one ref listing. */
export function releaseTags(source: string, target?: string): ReleaseTag[] {
  const rows = git(source, "for-each-ref", ...(target ? ["--merged", target] : []),
    "--format=%(refname:strip=2)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)", "refs/tags");
  return rows.split("\n").filter(Boolean).flatMap((row) => {
    const [name, object, type, peeled, peeledType] = row.split("\0");
    if (!name || !stableVersion(name) || !object) return [];
    const commit = type === "commit" ? object : type === "tag" && peeledType === "commit" ? peeled : undefined;
    if (!commit) return [];
    const raw = type === "tag" ? git(source, "cat-file", "tag", object) : null;
    const annotation = raw === null ? null : raw.slice(raw.indexOf("\n\n") + 2).trimEnd();
    return [{ name, commit, annotation }];
  });
}

export async function updateCandidate(source: string, rev?: string, snapshot = releaseTags): Promise<ReleaseTag> {
  const explicit = rev?.startsWith("refs/tags/") ? rev.slice("refs/tags/".length) : rev;
  if (explicit && stableVersion(explicit)) {
    const tags = snapshot(source);
    const tag = tags.find(({ name }) => name === explicit);
    if (tag) return tag;
  }
  const commit = await resolveCommit(source, rev);
  const tags = releaseTags(source, commit).sort((a, b) => compareVersions(b.name, a.name));
  if (rev === undefined) {
    if (!tags.length) throw new Error("no stable release tag is reachable from the default branch; give --commit <rev>");
    return tags[0]!;
  }
  const matches = tags.filter((tag) => tag.commit === commit);
  return matches.find((tag) => rev === tag.name || rev === `refs/tags/${tag.name}`) ?? matches[0] ??
    { name: "unversioned", commit, annotation: null };
}
