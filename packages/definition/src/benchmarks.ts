import type { BenchSuite, BenchTask, CheckSpec, Role, Stage } from "@churn/contracts";
import type { Document } from "./documents.ts";
import { toHarness, type Report } from "./roles.ts";
import { pointer } from "./schemas.ts";

export function toChecks(raw: Record<string, any> = {}): Record<string, CheckSpec> {
  return Object.fromEntries(
    Object.entries(raw).map(([name, c]) => [name, {
      run: c.run,
      timeoutMinutes: c.timeoutMinutes ?? 15,
      required: c.required ?? true,
      // Only when declared, so that the hash of a definition without them does not change.
      ...(c.workerDefault !== undefined && { workerDefault: c.workerDefault }),
      ...(c.level !== undefined && { level: c.level }),
      ...(c.runFiles !== undefined && { runFiles: c.runFiles }),
      ...(c.inheritEnv !== undefined && { inheritEnv: c.inheritEnv }),
    }]),
  );
}

/** `<host>:<owner>/<repo>@<sha>` or `{ codeForge, owner, repo, ref }`. */
function parseRepoRef(ref: any): { repository: string; commit: string } {
  if (typeof ref !== "string") return { repository: `${ref.owner}/${ref.repo}`, commit: ref.ref };
  const [repository, commit] = ref.slice(ref.indexOf(":") + 1).split("@");
  return { repository: repository!, commit: commit! };
}

export function buildSuites(
  documents: Document[],
  repository: { owner: string; name: string },
  roles: Record<string, Role>,
  stages: Record<string, Stage>,
  report: Report,
  warn: Report,
): Record<string, BenchSuite> {
  const names = new Set<string>();
  const suites: [string, BenchSuite][] = [];
  for (const { name: slug, file, data } of documents.filter((d) => d.kind === "suite")) {
    if (names.has(data.name)) report(file, "/name", `another suite is named "${data.name}"`);
    names.add(data.name);

    const taskFiles = documents.filter((d) => d.kind === "task" && d.suite === slug);
    const listed: string[] = data.tasks ?? [];
    listed.forEach((task, i) => {
      if (!taskFiles.some((d) => d.name === task))
        report(file, pointer("tasks", i), `benchmarks/${slug}/tasks/${task}.yaml does not exist`);
    });
    for (const task of taskFiles) {
      if (!listed.includes(task.name)) report(task.file, "", "this task is not listed in suite.yaml");
    }

    const configurationNames = new Set<string>();
    const configurations = (data.configurations ?? []).map((configuration: any, i: number) => {
      if (configurationNames.has(configuration.name))
        report(file, pointer("configurations", i, "name"), "configuration names must be unique");
      configurationNames.add(configuration.name);
      const overrides = (configuration.workers ?? []).map((override: any, j: number) => {
        const at = pointer("configurations", i, "workers", j);
        if (!Object.hasOwn(roles, override.worker))
          report(file, at + "/worker", `workers/${override.worker}/worker.md does not exist`);
        const raw = override.harness ?? { type: "claude-code", model: override.model };
        return [override.worker, toHarness(raw, (key, message) => report(file, at + pointer("harness", key), message))];
      });
      return { name: configuration.name, overrides: Object.fromEntries(overrides) };
    });

    const tasks = listed.flatMap((taskSlug): BenchTask[] => {
      const task = taskFiles.find((d) => d.name === taskSlug);
      if (task === undefined) return [];
      const refs = (task.data.startingRepoRefs ?? []).map(parseRepoRef);
      if (refs.length !== 1 || refs[0].repository !== `${repository.owner}/${repository.name}`) {
        report(task.file, "/startingRepoRefs", "a task must pin one commit of the factory's repository");
        return [];
      }
      return [
        {
          slug: taskSlug,
          title: task.data.title,
          prompt: task.data.prompt,
          successCriteria: task.data.successCriteria,
          baseCommit: refs[0].commit,
          hiddenChecks: toChecks(task.data["x-churn"]?.checks),
        },
      ];
    });

    if (data.stage === undefined) warn(file, "", "only suites that target a stage are active in this version");
    else if (!Object.hasOwn(stages, data.stage)) report(file, "/stage", `stage "${data.stage}" does not exist`);
    else suites.push([slug, { slug, name: data.name, stage: data.stage, configurations, tasks }]);
  }
  return Object.fromEntries(suites);
}

/** Scorers and automations do not run yet, but the spec's cross-file rules still hold for them. */
export function checkInactive(
  documents: Document[],
  roles: Record<string, Role>,
  stages: Record<string, Stage>,
  report: Report,
): void {
  const scorerNames = new Set<string>();
  for (const { kind, file, data, body } of documents) {
    if (kind !== "scorer" && kind !== "automation") continue;
    const workers: [string, string][] =
      kind === "scorer"
        ? (data.workers ?? []).map((w: string, i: number) => [pointer("workers", i), w])
        : data.worker === undefined ? [] : [["/worker", data.worker]];
    for (const [at, worker] of workers) {
      if (!Object.hasOwn(roles, worker)) report(file, at, `workers/${worker}/worker.md does not exist`);
    }
    const targets: [string, string][] =
      kind === "scorer"
        ? (data.stages ?? []).map((s: string, i: number) => [pointer("stages", i), s])
        : data.stage === undefined ? [] : [["/stage", data.stage]];
    for (const [at, stage] of targets) {
      if (!Object.hasOwn(stages, stage)) report(file, at, `stage "${stage}" does not exist`);
    }
    if (kind !== "scorer") continue;
    if (scorerNames.has(data.name)) report(file, "/name", `another scorer is named "${data.name}"`);
    scorerNames.add(data.name);
    if (body === "") report(file, "", "a scorer needs a rubric");
    const scores: number[] = (data.labels ?? []).map((l: any) => l.score);
    const passing: number = data.passingScore;
    if (new Set((data.labels ?? []).map((l: any) => l.value)).size !== scores.length)
      report(file, "/labels", "label values must be unique");
    else if (!scores.some((s) => s >= passing) || !scores.some((s) => s < passing))
      report(file, "/labels", "labels need one passing and one failing score");
  }
}
