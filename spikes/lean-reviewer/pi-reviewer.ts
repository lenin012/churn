// Setup C's only Pi extension: four tools over one fixture, and the guard that lets a request out only after its route
// has been verified. The price card is here because replay.ts's ledger and records must price alike.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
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

export const PI_PROVIDER = "openai-codex";
export const PI_MODEL = "gpt-6.2-sol";
export const PI_BASE_URL = "https://chatgpt.com/backend-api";
/** Where Pi renews the sign-in. */
const PI_TOKEN_URL = "https://auth.openai.com/oauth/token";
/** The paid individual `chatgpt_plan_type` values of openai/codex `codex-rs/protocol/src/auth.rs`, read 2026-12-28. */
const PERSONAL_PLANS = ["plus", "prolite", "pro", "promax"];
const LOCAL = /^http:\/\/127\.0\.0\.1:\d+$/;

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

/** Pi's usage of one answer, or nothing when it does not say. All zero means that it did not. */
export function piUsage(usage: any): Usage | undefined {
  const counts = [usage?.input, usage?.cacheRead, usage?.cacheWrite, usage?.output];
  if (!counts.every((n) => Number.isInteger(n) && n >= 0) || !(usage.input + usage.cacheRead + usage.cacheWrite > 0)) return;
  return {
    model: PI_MODEL, input: usage.input, read: usage.cacheRead, write5m: 0, write1h: usage.cacheWrite, output: usage.output,
  };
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

/** The system prompt a request carries: for this model a developer item of the input, not `instructions`. */
export function sentPrompt(payload: any): string | undefined {
  const item = (payload.input ?? []).find((i: any) => i.role === "developer" && typeof i.content === "string");
  return item?.content;
}

// ── The route ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** What Pi's own interfaces say of the route a request would take. Holds no credential. */
export interface RouteFacts {
  provider?: string;
  model?: string;
  baseUrl?: string;
  /** Providers that an extension registered. */
  registered: string[];
  /** `getProviderAuthStatus().source`: where Pi's sign-in for the provider is from. */
  status?: string;
  usingOAuth: boolean;
  subscription: boolean;
  apiKeyAuth: boolean;
  /** `getProviderAuth().source`: what a request is signed with. */
  signedWith?: string;
  signedBaseUrl?: string;
  /** The plan that the sign-in's own claim names. */
  plan?: string;
}

/**
 * What the owner states about billing. The harness does not verify it: Pi reports no credit balance or top-up setting.
 * It covers only a route that `routeProblem` accepts.
 */
export const OWNER_ATTESTATION =
  "the owner's statement, not checked here: these runs use the same personal Pi openai-codex/gpt-6.2-sol route as the " +
  "curator and foreman, are not paid by use and incur no per-run charge";

/**
 * Why an answer's headers contradict the statement. Only a plan that is not personal does: that credits exist does not
 * say that a request draws on them. Missing headers say nothing, and permit nothing.
 */
export function contradiction(headers: Record<string, unknown>): string | undefined {
  const seen = (name: string) => (typeof headers[name] === "string" ? headers[name].trim().toLowerCase() : undefined);
  const plan = seen("x-codex-plan-type");
  if (plan !== undefined && !PERSONAL_PLANS.includes(plan)) return "the provider reports a plan that is not personal";
}

/** Why no request may be sent on this route. */
export function routeProblem(f: RouteFacts, stubUrl?: string): string | undefined {
  const base = stubUrl ?? PI_BASE_URL;
  if (stubUrl !== undefined && !LOCAL.test(stubUrl)) return "the stub is not local";
  if (f.provider !== PI_PROVIDER) return `provider ${f.provider}`;
  if (f.model !== PI_MODEL) return `model ${f.model}`;
  if (f.baseUrl !== base) return "the model's base URL is not the expected endpoint";
  if (f.signedBaseUrl !== undefined && f.signedBaseUrl !== base) return "the sign-in names another endpoint";
  if (stubUrl === undefined && f.registered.includes(PI_PROVIDER)) return "an extension overrides the provider";
  if (f.status !== "stored") return `the provider's sign-in is from ${f.status}, not the stored credential`;
  if (!f.usingOAuth || f.signedWith !== "OAuth") return "the credential in use is not the stored OAuth sign-in";
  if (f.apiKeyAuth) return "the provider also takes an API key";
  if (!f.subscription) return "the sign-in is not a subscription";
  if (!PERSONAL_PLANS.includes(f.plan ?? "")) return `the sign-in's plan (${f.plan ?? "unknown"}) is not a personal one`;
}

const planClaim = (token: string | undefined): string | undefined => {
  try {
    const claims = JSON.parse(Buffer.from(token!.split(".")[1]!, "base64url").toString());
    const plan = claims["https://api.openai.com/auth"].chatgpt_plan_type;
    return typeof plan === "string" && /^[a-z_-]{1,30}$/i.test(plan) ? plan.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Lets `fetch` reach the endpoint once for each approval, with the approved token, and the sign-in renewal. Everything
 * else is refused here, whatever Pi did with a hook's error.
 */
export function wireGate(
  real: typeof fetch,
  { endpoint, tokenUrl, log }: { endpoint: string; tokenUrl?: string; log: (line: object) => void },
) {
  let approved: string | undefined;
  let sent = 0;
  return {
    approve: (token: string | undefined) => void (approved = token === undefined ? undefined : `Bearer ${token}`),
    sent: () => sent,
    async fetch(input: any, init?: any): Promise<Response> {
      const url: string = typeof input === "string" ? input : (input.href ?? input.url);
      if (tokenUrl !== undefined && url === tokenUrl) return real(input, { ...init, redirect: "error" });
      const signed = new Headers(init?.headers).get("authorization");
      if (url === endpoint && approved !== undefined && signed === approved) {
        approved = undefined;
        sent++;
        log({ sent });
        return real(input, { ...init, redirect: "error" });
      }
      // Without its query, which could hold anything.
      log({ blocked: url.split("?")[0], inference: url.includes("/responses") });
      throw new Error("blocked by the route guard");
    },
  };
}

export interface PiConfig {
  clone: string;
  brief: string;
  log: string;
  /** Looks at the route and says so, for a run with no message. */
  probe?: boolean;
  /** selfcheck only. Every address is local. */
  stub?: { url: string; registerUrl?: string; noRegister?: boolean; noAbort?: boolean };
}

// The parts of pi's ExtensionAPI used here; pi itself is not a dependency of this repository.
interface Pi {
  registerTool(tool: object): void;
  registerProvider(name: string, config: { baseUrl: string }): void;
  on(event: string, handler: (event: any, ctx: any) => unknown): void;
}

export default function (pi: Pi) {
  const config: PiConfig = JSON.parse(process.env.LEAN_PI!);
  const { stub } = config;
  if (stub && ![stub.url, stub.registerUrl ?? stub.url].every((url) => LOCAL.test(url))) throw new Error("the stub must be local");
  const files = fileTools(config.clone, config.brief);
  const log = (line: object) => appendFileSync(config.log, `${JSON.stringify(line)}\n`, { mode: 0o600 });

  const gate = wireGate(globalThis.fetch, {
    endpoint: `${stub?.url ?? PI_BASE_URL}/codex/responses`,
    tokenUrl: stub ? undefined : PI_TOKEN_URL,
    log,
  });
  const gated = gate.fetch as typeof fetch;
  globalThis.fetch = gated;
  globalThis.WebSocket = class {
    constructor() {
      throw new Error("blocked by the route guard");
    }
  } as unknown as typeof WebSocket;
  if (stub && !stub.noRegister) pi.registerProvider(PI_PROVIDER, { baseUrl: stub.registerUrl ?? stub.url });
  // Names only: what of the caller's environment reached Pi.
  log({ env: Object.keys(process.env).filter((name) => /^(OPENAI|CODEX|PI|ANTHROPIC)_/.test(name)).sort() });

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

  async function inspect(ctx: any): Promise<{ facts: RouteFacts; token?: string }> {
    const registry = ctx.modelRegistry;
    const provider = registry.getProvider(PI_PROVIDER);
    const signed = await registry.getProviderAuth(PI_PROVIDER);
    const token: string | undefined = signed?.auth.apiKey;
    return {
      token,
      facts: {
        provider: ctx.model?.provider,
        model: ctx.model?.id,
        baseUrl: ctx.model?.baseUrl,
        registered: [...registry.getRegisteredProviderIds()],
        status: registry.getProviderAuthStatus(PI_PROVIDER).source,
        usingOAuth: ctx.model !== undefined && registry.isUsingOAuth(ctx.model) === true,
        subscription: provider?.auth.oauth?.isSubscription === true,
        apiKeyAuth: provider?.auth.apiKey !== undefined,
        signedWith: signed?.source,
        signedBaseUrl: signed?.auth.baseUrl,
        plan: planClaim(token),
      },
    };
  }

  pi.on("session_start", async (_event, ctx) => {
    if (!config.probe) return;
    try {
      const { facts } = await inspect(ctx);
      log({ probe: facts, problem: routeProblem(facts, stub?.url) ?? null });
    } catch {
      log({ probe: null, problem: "the route facts cannot be read" });
    }
  });

  /** Set for good once an answer contradicts the owner's statement. */
  let contradicted: string | undefined;
  let answered = 0;
  // Pi only logs what this handler throws and sends the request anyway: the gate is what stops it, and `ctx.abort()`.
  pi.on("before_provider_request", async (event, ctx) => {
    gate.approve(undefined);
    try {
      if (config.probe) throw new Error("a probe sends nothing");
      if (contradicted) throw new Error(contradicted);
      if (globalThis.fetch !== gated) throw new Error("the guard's fetch was replaced");
      const payload = event.payload;
      const { facts, token } = await inspect(ctx);
      log({ route: facts });
      const problem = routeProblem(facts, stub?.url);
      if (problem) throw new Error(problem);
      if (payload.model !== PI_MODEL) throw new Error(`model ${payload.model}`);
      if (payload.service_tier !== undefined) throw new Error("a service tier with another price");
      const offered = offeredTools(payload);
      if (offered.join() !== TOOLS.join()) throw new Error(`tools ${offered.join(",")}`);
      const prompt = sentPrompt(payload);
      if (prompt === undefined) throw new Error("no system prompt in the request");
      log({ prompt: createHash("sha256").update(prompt).digest("hex"), tools: offered });
      gate.approve(token);
    } catch (error) {
      try {
        log({ refused: (error as Error).message });
        if (!stub?.noAbort) ctx.abort();
      } catch {
        process.exit(1);
      }
    }
  });
  pi.on("after_provider_response", (event) => {
    const h = event.headers ?? {};
    const seen = (name: string) => (typeof h[name] === "string" ? h[name].slice(0, 30) : undefined);
    // The credit balance is never read.
    log({
      response: {
        status: event.status,
        plan: seen("x-codex-plan-type"),
        primaryUsedPercent: seen("x-codex-primary-used-percent"),
        secondaryUsedPercent: seen("x-codex-secondary-used-percent"),
        hasCredits: seen("x-codex-credits-has-credits"),
        unlimited: seen("x-codex-credits-unlimited"),
      },
    });
    const found = contradiction(h);
    if (found) log({ contradiction: (contradicted = found) });
  });
  pi.on("message_end", (event) => {
    const { role, usage, stopReason } = event.message;
    // An answer with no request behind it is Pi's note of a request that was refused.
    if (role !== "assistant" || gate.sent() === answered) return;
    answered = gate.sent();
    log({ answer: { n: answered, usage: piUsage(usage) ?? null, stopReason } });
  });
}
