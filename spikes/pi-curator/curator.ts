// The pi extension of the curator. `run.ts` loads it, with what it needs in SF_CURATOR.
import { execFile, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  feature,
  ground,
  groundFeature,
  questions,
  workOrder,
  type Questions,
  type Rules,
} from "./schema.ts";

export interface CuratorSettings {
  repo: string;
  out: string;
  /** The tools that hand in a result. */
  tools: ("propose_order" | "propose_feature")[];
  /** Most lines a reading tool may return. */
  cap?: number;
  /** Most reading calls of one run. */
  budget?: number;
  search?: "compact";
  /** The ripgrep that `search` and the rules run. */
  rg: string;
  /** Set together with `publicNames`, when the run has rules. */
  mustAsk?: string[];
  publicNames?: string[];
  /** The text of the owner's answers so far. */
  answers?: string;
  size?: { files: number };
}

const READING = ["read", "grep", "find", "ls", "search"];

export interface Match {
  file: string;
  line: number;
  text: string;
}

export interface Limits {
  /** Files shown with their lines. */
  files: number;
  /** Lines shown of one such file. */
  lines: number;
  /** Files listed by name after those. */
  names: number;
}

const LIMITS: Limits = { files: 8, lines: 4, names: 40 };

const isTest = (file: string) => file.startsWith("test/") || file.includes(".test.") || file.includes("/test/");

export function shape(matches: Match[], limits: Limits): string {
  if (!matches.length) return "No match.";
  const ranked = [...Map.groupBy(matches, (match) => match.file)].sort(
    ([a, inA], [b, inB]) => Number(isTest(a)) - Number(isTest(b)) || inB.length - inA.length || a.localeCompare(b),
  );
  const out: string[] = [];
  let shown = 0;
  for (const [file, found] of ranked.slice(0, limits.files)) {
    const first = found.slice(0, limits.lines);
    shown += first.length;
    out.push(`${file} (${found.length})`, ...first.map(({ line, text }) => `  ${line}: ${text}`));
  }
  const named = ranked.slice(limits.files, limits.files + limits.names);
  out.push(...named.map(([file, found]) => `${file} (${found.length})`));
  const total = `Matching lines: ${matches.length}. Files: ${ranked.length}.`;
  out.push(shown < matches.length ? `${total} A narrower pattern, path or glob shows more.` : total);
  return out.join("\n");
}

/** `path` as ripgrep is to get it: relative to the repository, and inside it even through links. */
function within(repo: string, path: string): string {
  const target = resolve(repo, path);
  const real = relative(realpathSync(repo), realpathSync(target)).split(sep);
  if (real[0] === "..") throw new Error(`The path "${path}" leaves the repository.`);
  // ripgrep searches a path it is given, whatever its globs exclude.
  if (real.includes("node_modules") || real.includes(".git")) throw new Error(`The path "${path}" is not searched.`);
  return relative(repo, target) || ".";
}

async function ripgrep(rg: string, repo: string, pattern: string, path = ".", glob?: string, signal?: AbortSignal) {
  const args = [
    "--no-config",
    "--smart-case",
    "--line-number",
    "--with-filename",
    "--null",
    "--no-heading",
    "--color=never",
    "--max-columns=160",
    "--max-columns-preview",
    "--hidden",
    ...(glob ? [`--glob=${glob}`] : []),
    // After the caller's glob, because the later glob wins.
    "--glob=!node_modules",
    "--glob=!.git",
    `--regexp=${pattern}`,
    "--",
    within(repo, path),
  ];
  const run = promisify(execFile)(rg, args, { cwd: repo, signal, maxBuffer: 32 * 1024 * 1024 });
  const { stdout } = await run.catch((error) => {
    // 1 is no match. 2 with output is a search that could not read some file.
    if (error.code === 1 || (error.code === 2 && error.stdout)) return error as { stdout: string };
    throw new Error(error.stderr || error.message);
  });
  return stdout.split("\n").flatMap((row): Match[] => {
    const found = row.match(/^(.*?)\0(\d+):(.*?)\r?$/);
    return found ? [{ file: found[1]!.replace(/^\.\//, ""), line: Number(found[2]), text: found[3]! }] : [];
  });
}

function occurs(rg: string, repo: string, name: string): boolean {
  const args = [
    "--no-config",
    "--quiet",
    "--fixed-strings",
    "--hidden",
    "--glob=!node_modules",
    "--glob=!.git",
    `--regexp=${name}`,
    "--",
    ".",
  ];
  const { status, stderr, error } = spawnSync(rg, args, { cwd: repo, encoding: "utf8" });
  if (status !== 0 && status !== 1) throw new Error(stderr || error?.message);
  return status === 0;
}

export default function curator(pi: ExtensionAPI) {
  if (!process.env.SF_CURATOR) throw new Error("SF_CURATOR is not set");
  const settings: CuratorSettings = JSON.parse(process.env.SF_CURATOR);
  const { repo, out, tools, cap, budget, search, rg, mustAsk, publicNames, answers = "", size } = settings;

  const rules = (): Rules | undefined => {
    if (!mustAsk || !publicNames) return undefined;
    return { mustAsk, publicNames, answers, size, exists: (name) => occurs(rg, repo, name) };
  };

  const finish = (file: string, value: object) => {
    writeFileSync(join(out, file), `${JSON.stringify(value, null, 2)}\n`);
    return { content: [{ type: "text" as const, text: `wrote ${file}` }], details: {}, terminate: true };
  };

  const refuse = (what: string, problems: string[], entry: object) => {
    appendFileSync(join(out, "rejections.jsonl"), `${JSON.stringify({ problems, ...entry })}\n`);
    throw new Error(`The ${what} is refused:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
  };

  if (tools.includes("propose_order")) {
    pi.registerTool({
      name: "propose_order",
      label: "propose_order",
      description: "Hand in the work order. It is checked against the repository; fix what is refused and call again.",
      parameters: workOrder,
      async execute(_callId, order) {
        const problems = ground(order, repo, rules());
        if (problems.length) refuse("work order", problems, { order });
        return finish("order.json", order);
      },
    });
  }

  if (tools.includes("propose_feature")) {
    pi.registerTool({
      name: "propose_feature",
      label: "propose_feature",
      description:
        "Hand in a feature as slices. It is checked against the repository; fix what is refused and call again.",
      parameters: feature,
      async execute(_callId, proposed) {
        const problems = groundFeature(proposed, repo, rules());
        if (problems.length) refuse("feature", problems, { feature: proposed });
        return finish("feature.json", proposed);
      },
    });
  }

  pi.registerTool({
    name: "ask_owner",
    label: "ask_owner",
    description: "Ask the owner what the repository cannot tell. It ends your run.",
    parameters: questions,
    async execute(_callId, asked) {
      const wrong = asked.questions.find((question) => !question.options.includes(question.default));
      if (wrong) throw new Error(`The default "${wrong.default}" is not one of the options of "${wrong.question}".`);
      const file = join(out, "questions.json");
      const rounds: Questions[] = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).rounds : [];
      return finish("questions.json", { rounds: [...rounds, asked] });
    },
  });

  if (search === "compact") {
    pi.registerTool({
      name: "search",
      label: "search",
      description:
        "Search the repository with a regular expression. Returns the files with the most matching lines, " +
        "each with its count and first matching lines, then the names and counts of other files.",
      parameters: Type.Object({
        pattern: Type.String({ description: "The regular expression to search for, in ripgrep syntax." }),
        path: Type.Optional(Type.String({ description: "A directory or file under the repository to search." })),
        glob: Type.Optional(Type.String({ description: "A file glob that limits the search, such as *.ts." })),
      }),
      async execute(_callId, { pattern, path, glob }, signal) {
        const matches = await ripgrep(rg, repo, pattern, path, glob, signal);
        return { content: [{ type: "text" as const, text: shape(matches, LIMITS) }], details: {} };
      },
    });
  }

  if (typeof cap === "number") {
    pi.on("tool_result", (event) => {
      if (!READING.includes(event.toolName)) return;
      return {
        content: event.content.map((part) => {
          if (part.type !== "text") return part;
          const lines = part.text.split("\n");
          if (lines.length <= cap) return part;
          const note = `[Cut to ${cap} lines. Ask for a narrower range.]`;
          return { type: "text" as const, text: [...lines.slice(0, cap), note].join("\n") };
        }),
      };
    });
  }

  if (typeof budget === "number") {
    let calls = 0;
    pi.on("tool_call", (event) => {
      if (!READING.includes(event.toolName) || ++calls <= budget) return;
      return { block: true, reason: `The reading budget is used. Call ${[...tools, "ask_owner"].join(" or ")} now.` };
    });
  }
}
