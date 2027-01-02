// What `churn dashboard` shows, read from the registered checkouts, the databases and the allowance cache. It writes nothing.
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { AccountAllowance, AllowanceVerdict, AllowanceWindow, CodexWindow, UserConfig } from "@churn/contracts";
import { loadUserConfig } from "@churn/definition";
import { statePaths } from "@churn/journal";
import { AdmissionError, homeWarnings, noSideWarning, refusalLine, refusedRepos } from "./admission.ts";
import { evaluateAllowance, readAllowance } from "./allowance.ts";
import { codexMeter, evaluateCodexMeter, freshPercent } from "./codex-meter.ts";
import { isKilled, requestList } from "./curate.ts";
import { type LineRepo, lineOf, needsOf } from "./dashboard-line.ts";
import {
  fullCheckRecords, openRepos, recordRepos, requestRows, rosterRows, runtimeWaits, timingRecords,
} from "./db.ts";
import { slugOf } from "./order.ts";
import { fullCheckStatus } from "./periodic-full-checks.ts";
import { gatewayWarnings, workProblem } from "./pi.ts";
import { configuredCard, type PriceCard } from "./list-price.ts";
import { canonical, homeProblems } from "./project-home.ts";
import { recapRead, recapSource, type RecapStore } from "./recap-records.ts";
import { recapOf } from "./recap.ts";
import { rosterOf } from "./roster.ts";
import { loadFactory } from "./start.ts";
import { firstOfEach, readDbs, type Unread } from "./state.ts";
import { finalLanding, measure, type Records, timingGroups } from "./timing.ts";
import { workerRoles } from "./worker-allowance.ts";

/** The repository that this `churn` runs from. Its key is `churn`. */
export const ownRepo = resolve(fileURLToPath(new URL("../../../", import.meta.url)));

export interface Project {
  key: string;
  name: string;
  repo: string;
}

const realPath = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

const keyOf = (repo: string) =>
  repo === ownRepo ? "churn" : `${slugOf(basename(repo))}-${createHash("sha256").update(repo).digest("hex").slice(0, 8)}`;

/** The registered checkouts, then the other repositories that have records. */
async function projectsOf(recorded: string[]) {
  const warnings: string[] = [];
  let config: UserConfig | undefined;
  try {
    config = await loadUserConfig(process.env.CHURN_CONFIG_DIR!);
  } catch {
    // The cause is dropped, because it may quote a secret.
    warnings.push("The user config does not load, so only projects with records show.");
  }
  const registered = new Set((config?.factories ?? []).map((factory) => realPath(factory.path)));
  const repos = new Set([...registered, ...recorded.map(realPath)]);
  const projects = [...repos].map((repo): Project => ({ key: keyOf(repo), name: basename(repo), repo }));
  return { projects, registered, warnings, config };
}

/** What the owner has to do about admission: a line for each refused repository, or to declare a side. */
async function admissionWarnings(config: UserConfig | undefined, recorded: string[]) {
  // A config that does not load is named already.
  if (!config) return [];
  if (config.side === undefined) return [noSideWarning(join(process.env.CHURN_CONFIG_DIR!, "config.yaml"))];
  return (await refusedRepos(config, recorded)).map(refusalLine);
}

/** The project homes that cannot be used, but for the lines of `named`, and the factories that a home shadows. */
async function homeLines(config: UserConfig | undefined, named: string[]) {
  if (!config) return [];
  return [...homeProblems(config).filter((line) => !named.includes(line)), ...(await homeWarnings(config))];
}

export async function findProjects(): Promise<{ projects: Project[]; warnings: string[] }> {
  const { projects, warnings } = await projectsOf(readDbs(recordRepos).found.flat());
  return { projects, warnings };
}

/** The bytes of a regular file under the repository's `docs/` or `spikes/`, also after following links. */
export function repoFile(repo: string, path: string): Buffer | undefined {
  const served = (root: string, file: string) => ["docs", "spikes"].some((dir) => file.startsWith(join(root, dir) + sep));
  try {
    const wanted = join(repo, path);
    if (!served(repo, wanted)) return undefined;
    const real = realpathSync(wanted);
    if (!served(realpathSync(repo), real) || !statSync(real).isFile()) return undefined;
    return readFileSync(real);
  } catch {
    return undefined;
  }
}

/** The ten newest landings. */
function landedOf(records: Records[], now: number) {
  const landings = records.flatMap((records) =>
    [...timingGroups(records.orders).values()].flatMap((group) => {
      const final = finalLanding(group);
      if (final?.state !== "merged" || !final.mergedCommit) return [];
      const id = final.featureId ?? final.orderId;
      return [{ group, records, id, repo: final.repo, commit: final.mergedCommit, at: final.mergedAt }];
    }));
  return firstOfEach(landings, (landing) => `${landing.repo}\n${landing.id}`)
    .sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""))
    .slice(0, 10)
    .map(({ group, records, id, repo, commit, at }) => {
      const timing = measure(group, records, now);
      const implementer = timing.roles.implementer;
      const cold = implementer?.cold?.runs ?? 0;
      const resumed = implementer?.resumed?.runs ?? 0;
      return {
        id,
        repo,
        project: basename(repo),
        title: timing.title,
        commit: commit.slice(0, 7),
        at,
        floorMinutes: at === null ? null : timing.floorMinutes,
        gateMinutes: timing.gateMinutes,
        changedLines: timing.changedLines,
        tokens: timing.usage.tokens,
        missingTokenRuns: timing.usage.missingTokenRuns,
        runs: cold || resumed ? { cold, resumed } : null,
      };
    });
}

/** What the page shows of one account: its allowance, or that it uses the model gateway. */
interface AccountCard {
  account: string;
  /** Absent for Claude. */
  provider?: "codex";
  gateway?: true;
  readAt: string | null;
  /** Codex names a window by its length, in `windowMinutes`. */
  windows: {
    window: AllowanceWindow["window"] | CodexWindow["window"];
    windowMinutes?: number;
    model: string | null;
    resetsAt: string | null;
    usedPercent: number | null;
  }[];
  /** Codex has one, for all its workers, and it names no model. */
  verdicts: (AllowanceVerdict & { windowModel?: string | null; model?: string; windowMinutes?: number })[];
}

function codexCard(account: string, rows: CodexWindow[], now: Date): AccountCard {
  return {
    account,
    provider: "codex",
    readAt: rows.map((row) => row.observedAt).sort().at(-1) ?? null,
    windows: rows.map((row) => ({
      window: row.window,
      windowMinutes: row.windowMinutes,
      model: null,
      resetsAt: row.resetsAt,
      usedPercent: freshPercent(row, now),
    })),
    verdicts: [evaluateCodexMeter(rows, now)],
  };
}

/** A work installation reads no allowance. An account with a problem is named in the warnings only. */
const gatewayCards = (config: UserConfig): AccountCard[] =>
  Object.keys(config.accounts)
    .filter((account) => !workProblem(config, account))
    .map((account) => ({ account, gateway: true, readAt: null, windows: [], verdicts: [] }));

/** The cached reading and the verdicts of each account that a project's factory names. */
async function allowanceOf(
  projects: Project[], registered: Set<string>, waiting: Set<string>, top: string, now: Date, config?: UserConfig,
) {
  const warnings: string[] = [];
  const accounts = new Map<string, { thresholds: UserConfig["allowance"]["claude"]; models: Set<string>; codex: boolean }>();
  for (const { name, repo } of projects) {
    try {
      const { definition, config } = await loadFactory(repo);
      let account = accounts.get(definition.account);
      if (!account) {
        accounts.set(definition.account, (account = { thresholds: config.allowance.claude, models: new Set(), codex: false }));
      }
      for (const { harness, alternateHarness } of workerRoles(definition)) {
        if (harness.type === "claude-code") account.models.add(harness.model);
        account.codex ||= harness.type === "codex" || alternateHarness !== undefined;
      }
    } catch (error) {
      // The cause is dropped, because it may hold a secret. A refusal and a wait for a release are shown already.
      if (registered.has(repo) && !waiting.has(repo) && !(error instanceof AdmissionError)) {
        warnings.push(`The factory of ${name} does not load.`);
      }
    }
  }
  if (config?.side === "work") return { allowance: gatewayCards(config), warnings };
  const allowance = [...accounts].flatMap(([account, { thresholds, models, codex }]): AccountCard[] => {
    const rows = codexMeter(top, account) ?? [];
    const codexCards = codex || rows.length ? [codexCard(account, rows, now)] : [];
    let entry: AccountAllowance | undefined;
    try {
      entry = readAllowance(top, account);
    } catch {
      warnings.push("The allowance cache cannot be read.");
    }
    if (!entry || (!entry.reading && !entry.holds.length)) return codexCards;
    const windows = (entry.reading?.windows ?? []).map((window) => (
      window.resetsAt !== null && Date.parse(window.resetsAt) <= now.getTime() ? { ...window, usedPercent: null } : window
    ));
    const verdicts = [...models].map((model) => {
      const verdict = evaluateAllowance(entry, thresholds, model, now);
      return { ...verdict, windowModel: verdict.model ?? null, model };
    });
    return [{ account, readAt: entry.reading?.readAt ?? null, windows, verdicts }, ...codexCards];
  });
  return { allowance, warnings };
}

interface RoadmapItem {
  id: string;
  title: string;
  stage: string;
  progress?: { done: number; of: number };
  needsOwner?: boolean;
}

/**
 * The projects whose roadmap reads, and what each roadmap has running and next, and how much it has for later.
 * A project with no work coming up has a roadmap but no entry in `next`.
 */
function nextOf(projects: Project[]) {
  const warnings: string[] = [];
  const roadmaps: { project: string; link: string }[] = [];
  const next = projects.flatMap(({ key, name, repo }) => {
    const bytes = repoFile(repo, "docs/roadmap/roadmap.json");
    if (!bytes) return [];
    try {
      const all: RoadmapItem[] = JSON.parse(bytes.toString()).items;
      const count = (stage: string) => all.filter((item) => item.stage === stage).length;
      const items = ["running", "next"].flatMap((stage) => all.filter((item) => item.stage === stage))
        .map(({ id, title, stage, progress, needsOwner }) => ({ id, title, stage, progress, needsOwner }));
      const later = count("later");
      const evaluate = count("evaluate");
      const link = `/projects/${key}/roadmap/`;
      roadmaps.push({ project: name, link });
      if (!items.length && !later && !evaluate) return [];
      return [{ key, project: name, items, later, evaluate, link }];
    } catch {
      warnings.push(`The roadmap of ${name} does not parse.`);
      return [];
    }
  });
  return { next, roadmaps, warnings };
}

const unreadWarning = ({ path, kind }: Unread) =>
  kind === "older"
    ? `${path} is of an older churn: run \`churn reconcile\`.`
    : kind === "newer"
      ? `${path} is of a newer churn: restart \`churn dashboard\` with the current \`churn\`.`
      : `${path} cannot be read: the page will try again.`;

/** Add retirement to the dashboard's copy of the public roster, using the same first row for moved orders. */
export function lineRepos(listed: LineRepo[], rows: ReturnType<typeof rosterRows>): LineRepo[] {
  const chosen = firstOfEach(rows, (order) => `${order.repo}\n${order.order_id}`);
  return listed.map((repo) => ({
    ...repo,
    orders: repo.orders.map((order) => {
      const row = chosen.find((item) => item.repo === repo.repo && item.order_id === order.order);
      return { ...order, tasks: order.tasks.map((task) => ({
        ...task, retiredAt: (row?.tasks.find((item) => item.n === task.n)?.retired_at as string | null | undefined) ?? null,
      })) };
    }),
  }));
}

/** Each project's recap of the 24 hours until `now` (ADR 0154). The rows of `stores` have their home patches set. */
export function recapsOf(projects: Project[], stores: RecapStore[], unread: Unread[], now: Date, card: PriceCard | null) {
  const to = now.getTime();
  return projects.map(({ name, repo }) => ({
    project: name,
    ...recapOf(recapSource(canonical(repo), stores, unread), { from: to - 24 * 3_600_000, to, card }),
  }));
}

/** Everything that the floor page shows. */
export async function readFloor(now = new Date()) {
  const { found, unread } = readDbs((db) => {
    const known = { rows: rosterRows(db, { retirement: true }), requests: requestRows(db) };
    return {
      ...known, records: timingRecords(db), open: openRepos(db),
      checked: fullCheckRecords(db), waits: runtimeWaits(db), recap: recapRead(db, undefined, known),
    };
  });
  const waits = found.flatMap((database) => database.waits);
  const top = statePaths(process.env).top;
  const checked = found.flatMap((database) => database.checked);
  const recorded = found.flatMap(({ records, requests }) => [...records.orders, ...requests].map((row) => row.repo));
  const { projects, registered, warnings, config } = await projectsOf([...recorded, ...checked.map((row) => row.repo)]);
  const admissions = await admissionWarnings(config, found.flatMap((database) => database.open));
  const homes = await homeLines(config, admissions);
  const records = found.map((database) => database.records);

  const rows = found.flatMap((database) => database.rows);
  const { repos: listed, release } = await rosterOf(rows, top, [], waits);
  const repos = lineRepos(listed as unknown as LineRepo[], rows);
  const runtimeUpdates = listed.flatMap(({ repo, name, pendingRuntimeUpdate }) =>
    pendingRuntimeUpdate ? [{ repo, project: name, ...pendingRuntimeUpdate }] : []);
  // A killed run is failed by the next command that writes; here it is only left out.
  const requests = requestList(found.flatMap((database) => database.requests).filter((request) => !isKilled(request)));
  const gateways = config ? gatewayWarnings(config) : [];
  const waiting = new Set(waits.map((wait) => realPath(wait.repo)));
  const allowance = await allowanceOf(projects, registered, waiting, top, now, config);
  const next = nextOf(projects);
  const fullChecks = await fullCheckStatus(projects, checked);
  const card = await configuredCard().catch(() => null);
  // `rosterOf` has set the home patches on the rows that these share, so that no `git` runs twice.
  const recaps = recapsOf(projects, found.map(({ recap }) => recap), unread, now, card);

  return {
    fullChecks,
    at: now.toISOString(),
    warnings: [...warnings, ...admissions, ...gateways, ...homes, ...unread.map(unreadWarning),...allowance.warnings, ...next.warnings],
    needs: needsOf(repos, requests),
    runtimeUpdates,
    line: lineOf(repos, requests, records.flatMap(({ orders }) => [...timingGroups(orders).values()])),
    landed: landedOf(records, now.getTime()),
    allowance: allowance.allowance,
    next: next.next,
    roadmaps: next.roadmaps,
    recaps,
    ...(release && { release }),
  };
}
