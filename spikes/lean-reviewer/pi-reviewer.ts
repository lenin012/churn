// Setup C's only Pi extension: four tools over one fixture, and the guard that stops a request before it is sent. The
// price card is here because the guard and replay.ts's ledger must price alike.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { reader } from "../../packages/cli/src/reader.ts";

export const TOOLS = ["read", "ls", "grep", "review_diff"];

export const DIFF_ARGS = [
  "--no-pager", "-c", "core.fsmonitor=false", "diff", "--cached", "--no-ext-diff", "--no-textconv", "--submodule=short",
  "--merge-base", "--end-of-options", "main",
];

export interface Usage {
  model: string;
  input: number;
  read: number;
  write5m: number;
  write1h: number;
  output: number;
}

interface Rates {
  input: number;
  read: number;
  write5m: number;
  write1h: number;
  output: number;
}

/** US$ per million tokens, official list, standard tier. A request whose input passes `over` pays `long` on all of it. */
export const PRICES: Record<string, Rates & { over?: number; long?: Rates; url: string; read_on: string }> = {
  "claude-opus-5-6": {
    input: 4, write5m: 5, write1h: 8, read: 0.2, output: 20,
    url: "https://platform.claude.com/docs/en/about-claude/pricing", read_on: "2026-12-28",
  },
  "claude-sonnet-5-6": {
    input: 2, write5m: 2.5, write1h: 4, read: 0.1, output: 10,
    url: "https://platform.claude.com/docs/en/about-claude/pricing", read_on: "2026-12-28",
  },
  "claude-haiku-5-5": {
    input: 0.1, write5m: 0.125, write1h: 0.2, read: 0.01, output: 0.5,
    over: 100_000, long: { input: 0.5, write5m: 0.625, write1h: 1, read: 0.05, output: 2.5 },
    url: "https://platform.claude.com/docs/en/about-claude/pricing", read_on: "2026-12-28",
  },
  "claude-haiku-4-5-20251001": {
    input: 1, write5m: 1.25, write1h: 2, read: 0.1, output: 5,
    url: "https://platform.claude.com/docs/en/about-claude/pricing", read_on: "2026-12-28",
  },
  // The page's "30m write" and "12h write": Pi reports one write count, so the dearer one is used for both.
  "gpt-6.2-sol": {
    input: 2, write5m: 2.5, write1h: 5, read: 0.1, output: 10,
    over: 272_000, long: { input: 4, write5m: 5, write1h: 10, read: 0.2, output: 15 },
    url: "https://developers.openai.com/api/docs/pricing", read_on: "2026-12-28",
  },
};

export const PI_MODEL = "gpt-6.2-sol";
/** https://developers.openai.com/api/docs/models/gpt-6.2-sol, read 2026-12-28. */
export const PI_MAX_OUTPUT = 128_000;
const PI_MAX_INPUT = 922_000;
/** For what the provider may add to a request that the payload does not show. An assumption, not a documented figure. */
const HIDDEN_INPUT = 20_000;

export function rates(model: string) {
  const card = PRICES[model];
  if (!card) throw new Error(`no price for the model "${model}"`);
  return card;
}

export function price(u: Usage): number {
  const card = rates(u.model);
  for (const n of [u.input, u.read, u.write5m, u.write1h, u.output]) {
    if (!Number.isInteger(n) || n < 0) throw new Error("a token count is not a whole number");
  }
  const r = card.long && u.input + u.read + u.write5m + u.write1h > card.over! ? card.long : card;
  return (u.input * r.input + u.read * r.read + u.write5m * r.write5m + u.write1h * r.write1h + u.output * r.output) / 1e6;
}

/** No token is shorter than a byte, so the payload's bytes bound its tokens. All of them at the dearest input rate. */
export function worstCase(payload: unknown): number {
  const input = Math.min(Buffer.byteLength(JSON.stringify(payload)) + HIDDEN_INPUT, PI_MAX_INPUT);
  return price({ model: PI_MODEL, input: 0, read: 0, write5m: 0, write1h: input, output: PI_MAX_OUTPUT });
}

export function fileTools(clone: string, brief: string) {
  const repo = reader(clone, []);
  const briefPath = realpathSync(brief);
  const contents = (path: string) =>
    resolve(clone, path) === briefPath || resolve(clone, path) === resolve(brief)
      ? readFileSync(briefPath, "utf8")
      : repo.contents(repo.resolve(path));
  const under = (path: string) => {
    const name = path === "." ? "" : repo.resolve(path);
    const all = repo.files();
    return all.filter((file) => !name || file === name || file.startsWith(`${name}/`));
  };

  return {
    read(path: string, offset = 1, limit = 800): string {
      const lines = contents(path).split("\n");
      const out: string[] = [];
      let size = 0;
      let n = Math.max(1, offset);
      for (; n <= lines.length && out.length < limit && size < 60_000; n++) {
        const line = `${n}\t${lines[n - 1]!.slice(0, 4000)}`;
        out.push(line);
        size += line.length;
      }
      if (n <= lines.length) out.push(`[${lines.length - n + 1} more lines: read again with offset ${n}]`);
      return out.join("\n");
    },
    ls(path = "."): string {
      const files = under(path);
      const prefix = path === "." ? "" : `${repo.resolve(path)}/`;
      const entries = files.map((file) => file.slice(prefix.length)).map((rest) => rest.replace(/\/.*/, "/"));
      return [...new Set(entries)].join("\n");
    },
    grep(pattern: string, path = "."): string {
      const match = new RegExp(pattern);
      const found: string[] = [];
      for (const file of under(path)) {
        for (const [i, line] of repo.contents(file).split("\n").entries()) {
          if (match.test(line)) found.push(`${file}:${i + 1}:${line.slice(0, 400)}`);
          if (found.length === 200) return `${found.join("\n")}\n[stopped at 200 matches]`;
        }
      }
      return found.join("\n") || "no match";
    },
    reviewDiff: (): string =>
      execFileSync("git", DIFF_ARGS, {
        cwd: clone,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      }),
  };
}

/** Every tool a request declares. This model's arrive as `additional_tools` items in the input, not as `tools`. */
export function offeredTools(payload: any): string[] {
  const added = (payload.input ?? []).flatMap((item: any) => (item.type === "additional_tools" ? item.tools : []));
  return [...(payload.tools ?? []), ...added].map((t: any) => (t.type === "function" ? t.name : t.type));
}

export interface PiConfig {
  clone: string;
  brief: string;
  /** The run's reservation: no request is sent whose worst case could take the run past it. */
  capUsd: number;
  log: string;
  /** selfcheck only. */
  stubUrl?: string;
}

// The parts of pi's ExtensionAPI used here; pi itself is not a dependency of this repository.
interface Pi {
  registerTool(tool: object): void;
  registerProvider(name: string, config: { baseUrl: string }): void;
  on(event: string, handler: (event: any, ctx: any) => void): void;
}

export default function (pi: Pi) {
  const config: PiConfig = JSON.parse(process.env.LEAN_PI!);
  const files = fileTools(config.clone, config.brief);
  const log = (line: object) => appendFileSync(config.log, `${JSON.stringify(line)}\n`, { mode: 0o600 });

  if (config.stubUrl) {
    if (!config.stubUrl.startsWith("http://127.0.0.1:")) throw new Error("the stub must be local");
    pi.registerProvider("openai-codex", { baseUrl: config.stubUrl });
  }

  const tool = (name: string, description: string, properties: object, required: string[], run: (p: any) => string) =>
    pi.registerTool({
      name,
      label: name,
      description,
      parameters: { type: "object", properties, required, additionalProperties: false },
      async execute(_id: string, params: any) {
        return { content: [{ type: "text", text: run(params) }], details: {} };
      },
    });
  const path = { type: "string", description: "Relative to the repository root, or the brief's full path." };
  tool(
    "read", "Read a file of the repository, or the brief, with line numbers.",
    { path, offset: { type: "integer" }, limit: { type: "integer" } }, ["path"],
    (p) => files.read(p.path, p.offset, p.limit),
  );
  tool("ls", "List a folder of the repository.", { path }, [], (p) => files.ls(p.path));
  tool(
    "grep", "Search the repository's files for a JavaScript regular expression.",
    { pattern: { type: "string" }, path }, ["pattern"], (p) => files.grep(p.pattern, p.path),
  );
  tool("review_diff", `Run the review's diff command: git ${DIFF_ARGS.join(" ")}`, {}, [], () => files.reviewDiff());

  let spent = 0;
  let pending: number | undefined;
  // Pi only logs what this handler throws and sends the request anyway, so every refusal is `ctx.abort()`.
  pi.on("before_provider_request", (event, ctx) => {
    try {
      const payload = event.payload;
      if (payload.model !== PI_MODEL) throw new Error(`model ${payload.model}`);
      if (ctx.model.maxTokens > PI_MAX_OUTPUT) throw new Error("the model may answer at more length than priced");
      if (payload.service_tier !== undefined) throw new Error("a service tier with another price");
      const offered = offeredTools(payload);
      if (offered.join() !== TOOLS.join()) throw new Error(`tools ${offered.join(",")}`);
      // A request that reported no usage may have been billed in full.
      spent += pending ?? 0;
      pending = undefined;
      const worst = worstCase(payload);
      if (!(spent + worst <= config.capUsd)) throw new Error(`worst case ${worst} after ${spent} passes ${config.capUsd}`);
      pending = worst;
      log({ approved: worst, tools: offered });
    } catch (error) {
      try {
        log({ refused: (error as Error).message });
        ctx.abort();
      } catch {
        process.exit(1);
      }
    }
  });
  pi.on("message_end", (event) => {
    const { role, usage } = event.message;
    if (role !== "assistant" || pending === undefined) return;
    if (!usage || !(usage.input + usage.cacheRead + usage.cacheWrite > 0)) return;
    const used: Usage = {
      model: PI_MODEL, input: usage.input, read: usage.cacheRead, write5m: 0, write1h: usage.cacheWrite, output: usage.output,
    };
    spent += price(used);
    pending = undefined;
    log({ usage: used });
  });
}
