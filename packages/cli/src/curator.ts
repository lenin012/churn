// The pi extension of the curator: its only tools (ADR 0032). It takes what it needs from CHURN_CURATOR.
import { realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { statePaths } from "@churn/journal";
import { mergeTaken, splitQuestions, takenLines, withDefaults, withRevisions } from "./curator-defaults.ts";
import { feedbackUse, openDb, putRunNote } from "./db.ts";
import {
  type DefinitionFacts, featureDraft, groundFeature, groundOrder, orderDraft, questions, type FeatureDraft,
  type OrderDraft, type Questions, type Rules, type TakenDefault, withLane, withLaneDefinition,
} from "./draft.ts";
import { glob, reader } from "./reader.ts";

export interface CuratorContext {
  /** Where feedback is stored: the state directory, the project as recorded, the request and this run (ADR 0158). */
  state: string;
  project: string;
  requestId: string;
  run: string;
  runPid: number;
  repo: string;
  /** The file the result is written to. */
  result: string;
  deny: string[];
  mustAsk: string[];
  publicNames: string[];
  /** The text of the owner's answers so far, or "". */
  answers: string;
  /** The goal of each declared lane, by id; absent in a factory without lanes. */
  lanes?: Record<string, string>;
  /** What the factory declares now; absent when this run may not propose a lane definition. */
  definition?: DefinitionFacts;
  /** The owner's own request text, or "" for an external request. */
  request?: string;
  /**
   * Only for a request that takes defaults (ADR 0097): the file that the taken ones are saved to, those of earlier runs,
   * and the answers that may change one.
   */
  defaults?: { file: string; taken: TakenDefault[]; replies: { at: string; text: string }[] };
}

export type CuratorResult =
  | { kind: "order"; order: OrderDraft }
  | { kind: "feature"; feature: FeatureDraft }
  | { kind: "questions"; questions: Questions["questions"] };

// The parts of pi's ExtensionAPI used here; pi itself is not a dependency of this package.
interface Pi {
  registerTool(tool: {
    name: string;
    label: string;
    description: string;
    parameters: object; // JSON Schema
    execute(
      callId: string,
      params: any,
    ): Promise<{ content: { type: "text"; text: string }[]; details: object; terminate?: boolean }>;
  }): void;
  on(event: "context", handler: (event: { messages: Message[] }) => { messages: Message[] } | undefined): void;
}

export interface Message {
  role: string;
  content: string | { type: string; name?: string; text?: string }[];
  toolName?: string;
}

const MAX_LINES = 2000;
const MAX_CHARS = 50_000;

const text = { type: "string", minLength: 1 };
const count = { type: "integer", minimum: 1 };
const schema = (properties: object, ...required: string[]) => ({ type: "object", properties, required });

const within = (files: string[], name: string) =>
  name ? files.filter((file) => file === name || file.startsWith(`${name}/`)) : files;

function capped(found: string[], max: number, what: string) {
  const out = found.slice(0, max);
  if (found.length > max) out.push(`(${found.length - max} more ${what} left out)`);
  return out.join("\n") || `no ${what}`;
}

const refuse = (what: string, problems: string[]) => {
  if (problems.length) throw new Error(`${what} refused:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
};

export default function curator(pi: Pi) {
  if (!process.env.CHURN_CURATOR) throw new Error("CHURN_CURATOR is not set");
  const context: CuratorContext = JSON.parse(process.env.CHURN_CURATOR);
  const repo = reader(context.repo, context.deny);
  const root = realpathSync.native(context.repo);
  let accepted = false;
  const { defaults } = context;
  let taken = defaults?.taken ?? [];
  // Set by a lane definition, for which these are the owner's (ADR 0087), so that no default of them is taken again.
  let definesLane = false;

  const tool = (
    name: string,
    description: string,
    parameters: object,
    run: (params: any) => string | { text: string; terminate: true },
  ) =>
    pi.registerTool({
      name,
      label: name,
      description,
      parameters,
      execute: async (_callId, params) => {
        const out = run(params);
        const { text, terminate } = typeof out === "string" ? { text: out, terminate: undefined } : out;
        return { content: [{ type: "text", text }], details: {}, terminate };
      },
    });

  /** The readable files, and `path` as it is named among them. */
  function at(path?: string) {
    const files = repo.files();
    return { files, name: path ? repo.resolve(path, files) : "" };
  }

  tool(
    "read",
    `Read a file: at most ${MAX_LINES} lines and ${MAX_CHARS} characters in one call.`,
    schema({ path: text, offset: count, limit: count }, "path"),
    ({ path, offset = 1, limit = MAX_LINES }) => {
      const { files, name } = at(path);
      if (!files.includes(name)) throw new Error(`${path} is a folder; use ls`);
      const contents = repo.contents(name);
      if (contents.includes("\0")) throw new Error(`${path} is not a text file`);
      const lines = contents.replace(/\n$/, "").split("\n");
      if (offset > lines.length) throw new Error(`${path} has only ${lines.length} lines`);

      const shown = lines.slice(offset - 1, offset - 1 + Math.min(limit, MAX_LINES));
      while (shown.length > 1 && shown.join("\n").length > MAX_CHARS) shown.pop();
      const all = shown.join("\n");
      const out = all.slice(0, MAX_CHARS);
      if (out === all && shown.length === lines.length) return out;
      const cut = out === all ? "" : ", the last one cut short";
      return `${out}\n(shown: lines ${offset}-${offset + shown.length - 1} of ${lines.length}${cut})`;
    },
  );

  tool(
    "grep",
    "Search files line by line with a JavaScript regular expression; glob narrows the files, such as *.ts.",
    schema({ pattern: text, path: text, glob: text, ignoreCase: { type: "boolean" } }, "pattern"),
    ({ pattern, path, glob: only, ignoreCase }) => {
      const expression = new RegExp(pattern, ignoreCase ? "i" : "");
      const { files, name } = at(path);
      const wanted = only ? glob(only, join(root, files.includes(name) ? "" : name)) : undefined;
      const matches = within(files, name)
        .filter((file) => !wanted || wanted.test(join(root, file)))
        .flatMap((file) => {
          const contents = repo.contents(file);
          if (contents.includes("\0")) return [];
          return contents
            .split(/\r?\n/)
            .flatMap((line, i) => (expression.test(line) ? [`${file}:${i + 1}: ${line.slice(0, 300)}`] : []));
        });
      return capped(matches, 100, "matches");
    },
  );

  tool("find", "Find files by a glob, such as *.ts or src/**/*.md.", schema({ pattern: text, path: text }, "pattern"),
    ({ pattern, path }) => {
      const { files, name } = at(path);
      const wanted = glob(pattern, join(root, name));
      return capped(within(files, name).filter((file) => wanted.test(join(root, file))), 200, "files");
    },
  );

  tool("ls", "List a folder of the repository.", schema({ path: text }), ({ path }) => {
    const { files, name } = at(path);
    if (files.includes(name)) return name;
    const children = within(files, name).map((file) => file.slice(name ? name.length + 1 : 0).replace(/\/.*/, "/"));
    return [...new Set(children)].join("\n");
  });

  /** Whether a name occurs in any of `files`. */
  const existsIn = (files: string[]) => (name: string) => files.some((file) => repo.contents(file).includes(name));

  function check<Draft extends Pick<OrderDraft, "evidence">>(
    what: string,
    draft: Draft,
    paths: string[],
    ground: (draft: Draft, repo: string, rules: Rules) => string[],
  ) {
    const files = repo.files();
    const quoted = draft.evidence.map(({ file }) => file);
    const reasons = (named: string[], reason: (path: string) => string | undefined) =>
      refuse(what, named.flatMap((path) => reason(path) ?? []));
    // Both before the draft is checked against the disk, which would tell what a hidden file holds or whether it exists.
    reasons([...quoted, ...paths], repo.hidden);
    reasons(quoted, (path) => {
      try {
        repo.resolve(path, files);
      } catch (error) {
        return (error as Error).message;
      }
    });
    const { mustAsk, publicNames, answers, lanes, definition, request } = context;
    const exists = existsIn(files);
    refuse(what, ground(draft, root, { mustAsk, publicNames, answers, exists, lanes, definition, request }));
  }

  function open() {
    if (accepted) throw new Error("this run already has its result");
  }

  function accept(made: CuratorResult) {
    writeFileSync(context.result, JSON.stringify(made));
    accepted = true;
    return { text: `accepted: ${made.kind}`, terminate: true as const };
  }

  /** Renamed over the file, so that a killed run leaves a whole list. */
  function save(next: TakenDefault[]) {
    if (!defaults) return;
    writeFileSync(`${defaults.file}.tmp`, JSON.stringify(next));
    renameSync(`${defaults.file}.tmp`, defaults.file);
    taken = next;
  }

  /** Only a default with a later reply can have been changed. */
  const revisable = taken.filter(({ at }) => defaults?.replies.some((reply) => reply.at > at));

  function propose<Draft extends OrderDraft | FeatureDraft>(
    name: string,
    description: string,
    parameters: { properties: object },
    what: string,
    verify: (draft: Draft) => void,
    result: (draft: Draft) => CuratorResult,
  ) {
    tool(name, `${description} This ends the run.`, withRevisions(parameters, revisable), (params) => {
      open();
      const { draft, kept, problems } = withDefaults<Draft>(params, taken, defaults?.replies ?? []);
      refuse(what, problems);
      verify(draft as Draft);
      save(kept);
      return accept(result(draft as Draft));
    });
  }

  const routed = withLane(orderDraft, context.lanes);
  const orderSchema = context.definition ? withLaneDefinition(routed) : routed;
  propose<OrderDraft>(
    "propose_order",
    "Propose one work order.",
    orderSchema,
    "The work order is",
    (order) => {
      if (order.lane_definition) definesLane = true;
      check("The work order is", order, [...order.scope.change, ...order.scope.add], groundOrder);
    },
    (order) => ({ kind: "order", order }),
  );

  propose<FeatureDraft>(
    "propose_feature",
    "Propose a feature, split into slices.",
    withLane(featureDraft, context.lanes),
    "The feature is",
    (feature) => {
      const paths = feature.slices.flatMap(({ touches, adds }) => [...touches, ...adds]);
      check("The feature is", feature, paths, groundFeature);
    },
    (feature) => ({ kind: "feature", feature }),
  );

  const ends = defaults
    ? "Churn takes the eligible defaults and asks the owner the rest; the run ends only if a question is left."
    : "This ends the run.";
  tool("ask_owner", `Ask the owner what the repository cannot answer. ${ends}`, questions, ({ questions }: Questions) => {
    open();
    const bad = questions.filter((q) => q.default !== undefined && !q.options.includes(q.default));
    refuse("The questions are", bad.map((q) => `The default "${q.default}" of ${q.field} is not one of its options.`));
    if (!defaults) return accept({ kind: "questions", questions });

    const { publicNames, answers } = context;
    const mustAsk = definesLane ? [...context.mustAsk, "public_name", "breaking"] : context.mustAsk;
    const rules = { mustAsk, publicNames, answers, exists: existsIn(repo.files()) };
    const split = splitQuestions(questions, rules, new Date().toISOString());
    save(mergeTaken(taken, split.taken, split.asked));
    if (split.asked.length) return accept({ kind: "questions", questions: split.asked });
    return `No question is left to ask the owner. Churn took these defaults:\n${takenLines(split.taken)}\nGo on to a draft now.`;
  });

  tool("feedback", feedbackUse, schema({ text }, "text"), (params) => {
    // A killed run can leave its pi behind.
    try {
      process.kill(context.runPid, 0);
    } catch {
      throw new Error("the run that started this has ended");
    }
    const db = openDb(statePaths({ CHURN_STATE_DIR: context.state }).db);
    try {
      const { project: repo, run: runId, requestId } = context;
      putRunNote(db, { role: "curator", repo, runId, requestId, text: params.text });
    } finally {
      db.close();
    }
    return "feedback recorded";
  });

  // A request's runs resume one session, and an earlier run's note must not reach this one.
  pi.on("context", ({ messages }) => {
    const prompt = messages.findLastIndex(({ role }) => role === "user");
    let changed = false;
    const kept = messages.flatMap((message, i) => {
      if (i >= prompt) return [message];
      if (message.role === "toolResult" && message.toolName === "feedback") {
        changed = true;
        return [];
      }
      const { content } = message;
      if (message.role !== "assistant" || typeof content === "string") return [message];
      const rest = content.filter(({ type, name }) => type !== "toolCall" || name !== "feedback");
      if (rest.length === content.length) return [message];
      changed = true;
      const says = rest.some(({ type }) => type === "text" || type === "toolCall");
      return says ? [{ ...message, content: rest }] : [];
    });
    // Nothing returned keeps the cached prefix.
    if (changed) return { messages: kept };
  });
}
