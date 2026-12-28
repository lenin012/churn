// The pi extension of the curator: its only tools (ADR 0032). It takes what it needs from CHURN_CURATOR.
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type DefinitionFacts, featureDraft, groundFeature, groundOrder, orderDraft, questions, type FeatureDraft,
  type OrderDraft, type Questions, type Rules, withLane, withLaneDefinition,
} from "./draft.ts";
import { glob, reader } from "./reader.ts";

export interface CuratorContext {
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

  const tool = (name: string, description: string, parameters: object, run: (params: any) => string, terminate?: true) =>
    pi.registerTool({
      name,
      label: name,
      description,
      parameters,
      execute: async (_callId, params) => ({
        content: [{ type: "text", text: run(params) }],
        details: {},
        terminate,
      }),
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
    const exists = (name: string) => files.some((file) => repo.contents(file).includes(name));
    refuse(what, ground(draft, root, { mustAsk, publicNames, answers, exists, lanes, definition, request }));
  }

  const result = <Params>(name: string, description: string, parameters: object, make: (params: Params) => CuratorResult) =>
    tool(
      name,
      `${description} This ends the run.`,
      parameters,
      (params) => {
        if (accepted) throw new Error("this run already has its result");
        const made = make(params);
        writeFileSync(context.result, JSON.stringify(made));
        accepted = true;
        return `accepted: ${made.kind}`;
      },
      true,
    );

  const routed = withLane(orderDraft, context.lanes);
  const orderSchema = context.definition ? withLaneDefinition(routed) : routed;
  result("propose_order", "Propose one work order.", orderSchema, (order: OrderDraft) => {
    check("The work order is", order, [...order.scope.change, ...order.scope.add], groundOrder);
    return { kind: "order", order };
  });

  const featureSchema = withLane(featureDraft, context.lanes);
  result("propose_feature", "Propose a feature, split into slices.", featureSchema, (feature: FeatureDraft) => {
    const paths = feature.slices.flatMap(({ touches, adds }) => [...touches, ...adds]);
    check("The feature is", feature, paths, groundFeature);
    return { kind: "feature", feature };
  });

  result("ask_owner", "Ask the owner what the repository cannot answer.", questions, ({ questions }: Questions) => {
    const bad = questions.filter((question) => !question.options.includes(question.default));
    refuse("The questions are", bad.map((q) => `The default "${q.default}" of ${q.field} is not one of its options.`));
    return { kind: "questions", questions };
  });
}
