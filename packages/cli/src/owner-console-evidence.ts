// The recorded evidence that `driver-floor --details` adds for the owner console (ADR 0075). Only what is recorded or
// committed is given, never a guess, and nothing is written: the Git commands only read.
import { execFileSync } from "node:child_process";
import { loadDefinition } from "@churn/definition";
import type { UserConfig } from "@churn/contracts";
import type { requestRows, rosterRows, traceRows } from "./db.ts";
import { sourceFor } from "./project-home.ts";

const FINISHED = 30;
const HISTORY = 30;
const SOURCES = 60;
const FAILED_MERGES = 5;
const LONG = 600;

const cut = (text: string | null | undefined, length = LONG) =>
  text && text.length > length ? `${text.slice(0, length)}… [cut]` : (text ?? null);

export interface Evidence {
  repo: string;
  config: UserConfig;
  orders: ReturnType<typeof rosterRows>;
  records: ReturnType<typeof traceRows>;
  requests: ReturnType<typeof requestRows>;
  /** The status of an unfinished order, with what releases it. */
  status: (order: any) => object;
}

export async function evidence({ repo, config, orders, records, requests, status }: Evidence) {
  const recordOf = new Map(records.map((record) => [record.orderId, record]));
  return {
    trace: trace(orders, recordOf, status),
    history: history(requests, orders, recordOf),
    sources: await sources(repo, config),
  };
}

type Records = Map<string, Evidence["records"][number]>;

/** Every unfinished work order, and the newest of the finished ones. */
function trace(rows: Evidence["orders"], records: Records, status: Evidence["status"]) {
  const current = (order: any) => order.state === "open" || order.state === "blocked";
  const finished = (rows as any[]).filter((order) => !current(order))
    .toSorted((a, b) => b.updated_at.localeCompare(a.updated_at));
  const shown = [...(rows as any[]).filter(current), ...finished.slice(0, FINISHED)];
  return {
    cut: finished.length > FINISHED,
    orders: shown.map((order) => {
      const record = records.get(order.order_id);
      const [request = null, ...others] = record?.requests ?? [];
      return {
        order: order.order_id,
        title: order.title,
        state: order.state,
        request,
        ...(request === null ? { requestLink: "not recorded" } : {}),
        ...(others.length ? { conflictingRequests: others } : {}),
        need: cut(record?.need),
        ...(current(order) ? { current: status(order) } : {}),
        tasks: order.tasks.map((task: any) => {
          const last = task.attempts.at(-1);
          return {
            n: task.n,
            role: task.role,
            state: task.state,
            lastOutcome: last
              ? { result: last.result, outcome: last.outcome, summary: cut(last.summary), endedAt: last.ended_at }
              : null,
          };
        }),
        reason: cut(order.recordedReason),
        hold: record?.hold ?? null,
        waits: record?.waits ?? [],
        failedMerges: record?.failedMerges.slice(0, FAILED_MERGES) ?? [],
        ...((record?.failedMerges.length ?? 0) > FAILED_MERGES ? { failedMergesCut: true } : {}),
        mergedCommit: order.merged_commit,
      };
    }),
  };
}

function history(requests: Evidence["requests"], orders: Evidence["orders"], records: Records) {
  const handedIn = requests.filter(({ state }) => state === "handed_in")
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return {
    cut: handedIn.length > HISTORY,
    requests: handedIn.slice(0, HISTORY).map(({ requestId, origin, text, createdAt, updatedAt }) => ({
      request: requestId,
      origin,
      text: cut(text),
      createdAt,
      updatedAt,
      orders: (orders as any[])
        .filter((order) => records.get(order.order_id)?.requests.includes(requestId))
        .map((order) => order.order_id),
    })),
  };
}

type Kind = "guidance" | "readme" | "roadmap" | "backlog" | "plan" | "decision";

/** In the order in which they are kept when there are too many. */
const KINDS: [Kind, RegExp][] = [
  ["readme", /^readme$/],
  ["roadmap", /^roadmaps?$/],
  ["backlog", /^backlogs?$/],
  ["plan", /^plans?$/],
  ["decision", /^(decisions?|adrs?)$/],
];

/** What a Markdown file's name says it is, or else its nearest folder that says so. */
function kindOf(path: string): Kind | undefined {
  if (!/\.(md|markdown)$/i.test(path)) return undefined;
  const parts = path.toLowerCase().replace(/\.[^./]+$/, "").split("/").reverse();
  for (const part of parts) {
    const words = part.split(/[-_. ]+/);
    const found = KINDS.find(([, name]) => words.some((word) => name.test(word)));
    if (found) return found[0];
  }
  return undefined;
}

const git = (repo: string, ...args: string[]) =>
  execFileSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "--literal-pathspecs", "-C", repo, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });

/** The text of each object, read by one process. */
function contents(repo: string, objects: string[]): string[] {
  const output = execFileSync("git", ["-C", repo, "cat-file", "--batch"], {
    input: objects.map((object) => `${object}\n`).join(""),
    maxBuffer: 64 * 1024 * 1024,
  });
  let at = 0;
  // Each is "<object> blob <size>\n", then that many bytes and a newline.
  return objects.map(() => {
    const start = output.indexOf("\n", at) + 1;
    const size = Number(output.toString("utf8", at, start).trim().split(" ")[2]);
    at = start + size + 1;
    return output.toString("utf8", start, start + size);
  });
}

/** The factory, without asking `wt` for the default branch, which may write to the repository's Git config. */
async function factoryOf(repo: string, config: UserConfig) {
  try {
    const { defaultBranch: _, ...source } = sourceFor(config, repo).source;
    const loaded = await loadDefinition(source);
    return loaded.ok ? loaded.definition : undefined;
  } catch {
    return undefined;
  }
}

/** The default branch's name and commit. A factory that loads merges into it (`loadDefinition` refuses another). */
function defaultCommit(repo: string, target: string | undefined) {
  for (const branch of target === undefined ? ["main", "master"] : [target]) {
    try {
      return git(repo, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`).trim();
    } catch {
      // No such branch.
    }
  }
  return undefined;
}

const heading = (text: string) => /^#[ \t]+(.+?)[ \t#]*$/m.exec(text)?.[1];

/** A decision record's status, as a line or as the text under a heading. */
const statusLine = (text: string) =>
  (/^[-*_> \t]*status[*_ \t]*:[*_ \t]*(.+)$/im.exec(text) ?? /^#+[ \t]*status[ \t]*\n+(?!#)(.+)$/im.exec(text))?.[1]?.trim();

/** An index of the documents at the default branch's commit, without their content. */
async function sources(repo: string, config: UserConfig) {
  const definition = await factoryOf(repo, config);
  const commit = defaultCommit(repo, definition?.merge.target);
  if (!commit) return { cut: false, files: [], unknown: "the default branch's commit is not known" };

  // The object of each regular file.
  const tracked = new Map(
    git(repo, "ls-tree", "-r", "-z", "--full-tree", commit).split("\0").flatMap((line) => {
      const match = /^100\d+ blob (\w+)\t([\s\S]+)$/.exec(line);
      return match ? [[match[2]!, match[1]!] as const] : [];
    }),
  );
  const found = new Map<string, Kind>();
  for (const role of Object.values(definition?.roles ?? {})) {
    for (const { path } of role.guidance) if (tracked.has(path)) found.set(path, "guidance");
  }
  const depth = (path: string) => path.split("/").length;
  for (const [kind] of KINDS) {
    const paths = [...tracked.keys()].filter((path) => !found.has(path) && kindOf(path) === kind)
      // Numbered records: the newest are kept.
      .toSorted((a, b) => depth(a) - depth(b) || (kind === "decision" ? b.localeCompare(a) : a.localeCompare(b)));
    for (const path of paths) found.set(path, kind);
  }

  const shown = [...found].slice(0, SOURCES);
  const texts = contents(repo, shown.map(([path]) => tracked.get(path)!));
  const files = shown.map(([path, kind], i) => {
    const status = kind === "decision" ? statusLine(texts[i]!) : undefined;
    return {
      path,
      commit,
      kind,
      title: cut(heading(texts[i]!) ?? path.split("/").at(-1)!, 120),
      ...(status ? { status: cut(status, 120) } : {}),
    };
  });
  return { cut: found.size > SOURCES, files };
}
