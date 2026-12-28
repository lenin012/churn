import { posix } from "node:path";
import type { Edge, Gate, Role, Stage } from "@churn/contracts";
import { normalizeText } from "./parse.ts";
import type { Report } from "./roles.ts";
import { pointer } from "./schemas.ts";

const reserved = ["needs_input", "failed"];

export interface Blueprint {
  start: string;
  stages: Record<string, Stage>;
}

/** One blueprint of factory.yaml and the checks around it. */
export interface Declaration {
  blueprint: any;
  at: string; // JSON pointer of the blueprint
  checks: Record<string, any>; // those its stages may name
  own: Record<string, any>; // those it declares itself
  checksAt: string; // JSON pointer of `own`
}

export function buildBlueprint(
  files: Record<string, string>,
  factory: Record<string, any>,
  roles: Record<string, Role>,
  foreman: string,
  report: Report,
  { blueprint, at: base, checks, own, checksAt }: Declaration,
): Blueprint {
  const error = (path: string, message: string) => report("factory.yaml", path, message);
  if (blueprint === undefined) {
    error(base, "a blueprint is required");
    return { start: "", stages: {} };
  }
  if (blueprint.worker !== foreman) error(base + "/worker", "the blueprint's worker must be the foreman");

  const attempts: number = factory["x-churn"].limits?.attempts ?? 3;
  const manual = (factory["x-churn"].merge?.policy ?? "manual") === "manual";
  const raw: Record<string, any> = blueprint.stages;
  const isMerge = (name: string) => Object.hasOwn(raw, name) && raw[name]["x-churn"]?.action === "merge";

  const stages = Object.entries(raw).map(([name, stage]): [string, Stage] => {
    const at = base + pointer("stages", name);
    const xchurn = stage["x-churn"] ?? {};
    const action = xchurn.action ?? "work";

    if (!Object.hasOwn(roles, stage.worker)) error(at + "/worker", `workers/${stage.worker}/worker.md does not exist`);
    else if (roles[stage.worker]!.kind === "curator") error(at + "/worker", "a stage may not use the curator");
    else if (roles[stage.worker]!.kind === "lead") error(at + "/worker", "a stage may not use the lead");
    else if (roles[stage.worker]!.kind === "driver") error(at + "/worker", "a stage may not use the driver");
    else if (stage.worker === foreman && action !== "merge")
      error(at + "/worker", "only a merge stage may use the foreman");

    let prompt: string = typeof stage.prompt === "string" ? stage.prompt : "";
    if (typeof stage.prompt !== "string") {
      const file = posix.normalize(stage.prompt.file);
      if (Object.hasOwn(files, file)) prompt = normalizeText(files[file]!).trim();
      else error(at + "/prompt/file", `${stage.prompt.file} does not exist`);
    }

    (xchurn.checks ?? []).forEach((check: string, i: number) => {
      if (!Object.hasOwn(checks, check)) error(at + pointer("x-churn", "checks", i), `check "${check}" is not declared`);
    });

    const gates = Object.entries<any>(stage.gates ?? {});
    if (gates.length > 1) error(at + "/gates", "at most one gate per stage is supported");
    const gate: Gate | undefined =
      gates.length === 0
        ? undefined
        : {
            name: gates[0]![0],
            openOn: gates[0]![1]["x-churn"].openOn,
            prompt: gates[0]![1].prompt,
            answers: gates[0]![1]["x-churn"].answers,
          };
    if (action === "merge") {
      if (xchurn.checks !== undefined) error(at + "/x-churn/checks", "a merge stage has no checks");
      if (gate !== undefined) error(at + "/gates", "a merge stage has no gate");
    }

    const list = Array.isArray(stage.to);
    const to: Edge[] = list
      ? stage.to.map((e: any) => ({ to: e.stage, outcomes: e["x-churn"].outcomes, when: e.when }))
      : [{ to: stage.to, outcomes: ["done"] }];
    const edgeAt = (i: number) => at + (list ? pointer("to", i) : "/to");

    to.forEach((edge, i) => {
      const target = edgeAt(i) + (list ? "/stage" : "");
      if (edge.to !== "end" && !Object.hasOwn(raw, edge.to)) error(target, `stage "${edge.to}" does not exist`);
      if (manual && isMerge(edge.to) && !(list && edge.outcomes.every((o) => gate?.answers.includes(o))))
        error(target, "with merge.policy manual, an edge into a merge stage accepts only this stage's gate answers");
      edge.outcomes.forEach((outcome, j) => {
        if (reserved.includes(outcome))
          error(edgeAt(i) + pointer("x-churn", "outcomes", j), `"${outcome}" is reserved`);
      });
    });

    const edgesFor = (word: string) => to.flatMap((edge, i) => (edge.outcomes.includes(word) ? [i] : []));
    const answers = gate?.answers ?? [];
    for (const word of new Set(to.flatMap((edge) => edge.outcomes))) {
      const [, second] = edgesFor(word);
      if (second !== undefined) error(edgeAt(second), `"${word}" leads to more than one edge`);
    }
    if (gate !== undefined) {
      const gateAt = at + pointer("gates", gate.name, "x-churn");
      for (const key of ["openOn", "answers"] as const) {
        gate[key].forEach((word, i) => {
          if (reserved.includes(word)) error(gateAt + pointer(key, i), `"${word}" is reserved`);
        });
      }
      gate.openOn.forEach((word, i) => {
        if (answers.includes(word)) error(gateAt + pointer("openOn", i), `"${word}" is also a gate answer`);
        else if (edgesFor(word).length > 0) error(gateAt + pointer("openOn", i), `"${word}" opens the gate and also leads to an edge`);
      });
      answers.forEach((word, i) => {
        if (edgesFor(word).length === 0) error(gateAt + pointer("answers", i), `answer "${word}" leads to no edge`);
      });
    }

    return [
      name,
      {
        name,
        action,
        role: stage.worker,
        prompt,
        ...(stage.inputs !== undefined && { inputs: stage.inputs }),
        ...(stage.outputs !== undefined && { outputs: stage.outputs }),
        checks: xchurn.checks ?? [],
        attempts: xchurn.attempts ?? attempts,
        ...(gate && { gate }),
        to,
      },
    ];
  });

  const run = new Set(stages.flatMap(([, stage]) => stage.checks));
  for (const [name, check] of Object.entries<any>(own)) {
    // The engine records the roles' setup commands as checks of these names.
    if (/^setup-\d+$/.test(name)) error(checksAt + pointer(name), `the name "${name}" is kept for setup commands`);
    if ((check.required ?? true) && !run.has(name))
      error(checksAt + pointer(name), `required check "${name}" is run by no stage`);
  }

  const entry = blueprint.start.to;
  const entryAt = base + "/start/to";
  if (Array.isArray(entry) && entry.length > 1) error(entryAt, "only one entry stage is supported");
  const start: string = Array.isArray(entry) ? entry[0].stage : entry;
  const built = Object.fromEntries(stages);
  if (!Object.hasOwn(built, start)) error(entryAt, `stage "${start}" does not exist`);
  else {
    if (manual && isMerge(start)) error(entryAt, "with merge.policy manual, work cannot start at a merge stage");
    const reached = new Set([start]);
    for (const name of reached) {
      for (const edge of built[name]?.to ?? []) reached.add(edge.to);
    }
    if (!reached.has("end")) error(entryAt, '"end" cannot be reached from the start stage');
  }
  return { start, stages: built };
}
