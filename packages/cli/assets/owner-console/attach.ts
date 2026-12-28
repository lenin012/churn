// The owner console inside Pi (ADR 0075): the guard on every model request, and where the floor and `/churn` of
// `controls.ts` are attached. Its providers are the gate; a handler only explains. `extension.ts` calls this with Pi's
// built-in providers and width helpers.
import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, relative } from "node:path";
import { type Binding, DELEGATED_TOOLS, extensionFiles, fingerprint, TOOLS } from "./binding.ts";
import { briefing } from "./briefing.ts";
import type { Exec } from "./client.ts";
import { controls, type Widths } from "./controls.ts";
import { directEdit } from "./direct-edit.ts";

export interface Model {
  provider: string;
  id: string;
  baseUrl?: string;
}

interface AuthInput {
  ctx: { env(name: string): Promise<string | undefined> };
  credential?: { type?: string; key?: string };
  signal?: AbortSignal;
}

type Request = (model: Model, ...rest: unknown[]) => unknown;

const METHODS = ["stream", "streamSimple", "fetchDeferred", "cancelDeferred", "generateImages", "classify"] as const;

// The parts of pi-ai's Provider and of pi's ExtensionAPI used here; pi itself is not a dependency of this package.
export interface Provider extends Partial<Record<(typeof METHODS)[number], Request>> {
  id: string;
  name: string;
  baseUrl?: string;
  headers?: unknown;
  auth: {
    apiKey?: { name: string; resolve(input: AuthInput): Promise<unknown> };
    oauth?: { isSubscription?: boolean };
  };
  getModels(): readonly Model[];
  getAllModels?(): readonly Model[];
  chatApis?: readonly string[];
  imageApis?: readonly string[];
  classifierApis?: readonly string[];
}

/** A component of `ctx.ui.custom`. */
export interface Component {
  render(width: number): string[];
  handleInput(data: string): void;
  invalidate(): void;
}

export interface Context {
  mode: string;
  model?: Model;
  sessionManager: {
    getSessionId(): string;
    getBranch(): { type: string; customType?: string; message?: { role?: string; content?: any } }[];
  };
  ui: {
    notify(message: string, type: "info" | "warning"): void;
    setWidget(key: string, content: string[] | (() => Pick<Component, "render" | "invalidate">)): void;
    select(title: string, options: string[]): Promise<string | undefined>;
    confirm(title: string, message: string): Promise<boolean>;
    input(title: string, placeholder: string): Promise<string | undefined>;
    editor(title: string, prefill: string): Promise<string | undefined>;
    custom<T>(
      factory: (
        tui: { requestRender(): void },
        theme: unknown,
        keybindings: { matches(data: string, id: string): boolean },
        done: (value: T) => void,
      ) => Component,
    ): Promise<T | undefined>;
  };
}

export interface Pi extends Exec {
  registerProvider(provider: Provider): void;
  registerCommand(name: string, options: { description: string; handler(args: string, ctx: Context): Promise<void> }): void;
  on(event: string, handler: (event: any, ctx: Context) => unknown): void;
  /** Without it the console cannot leave Read-only. */
  setActiveTools?(names: string[]): void;
  registerTool(tool: {
    name: string;
    label: string;
    description: string;
    parameters: object; // JSON Schema
    execute(
      toolCallId: string,
      params: any,
      signal?: AbortSignal,
      onUpdate?: unknown,
      ctx?: Context,
    ): Promise<{ content: { type: "text"; text: string }[]; details: undefined }>;
  }): void;
}

const unchanged = (binding: Binding) => fingerprint(binding) === binding.fingerprint;

const normal = (url: string | undefined) => (url && URL.canParse(url) ? new URL(url).href.replace(/\/+$/, "") : url);

const ASSISTANT_STATUS = {
  "read-only": "assistant: read-only",
  proposed: "direct edit proposed, not applied: /churn → Review direct edit",
  applying: "direct edit is being applied",
};

const catalog = (provider: Provider) => provider.getAllModels?.() ?? provider.getModels();

/** A failure of the sign-in, of access or of the model's name, as providers word it. */
const ACCESS_FAILURE =
  /\b40[134]\b|unauthori[sz]ed|forbidden|authenticat|permission|access denied|not have access|not[ _-]found|unknown model|model\b[^.]*\b(does not exist|not supported|not available)|invalid[ _-](api[ _-]key|token)|token\b[^.]*\bexpired|sign[ -]?in\b|log ?in\b/i;

/** The provider of the route, and why a model is not one that the route allows. */
function approval(binding: Binding, providers: Provider[]) {
  const { route } = binding;
  if (route.kind === "none") return undefined;
  const id = route.kind === "personal" ? "openai-codex" : "anthropic";
  const base = providers.find((provider) => provider.id === id);
  if (!base) return undefined;
  const listed = (model: string) => catalog(base).find((m) => `${id}/${m.id}` === model);
  // Only the sign-in of a subscription, or only the gateway's token.
  let auth: Provider["auth"] | undefined;
  if (route.kind === "personal") {
    if (base.auth.oauth?.isSubscription === true) auth = { oauth: base.auth.oauth };
  } else if (base.auth.apiKey) {
    const inherited = base.auth.apiKey;
    auth = {
      apiKey: {
        name: "Gateway token",
        async resolve(input) {
          const token = await input.ctx.env("ANTHROPIC_AUTH_TOKEN");
          if (!token) return undefined;
          // The copy of models.json may name the token as its key, which Pi passes here. No other key resolves.
          const credential = input.credential?.key === token ? input.credential : undefined;
          return inherited.resolve({ ...input, credential });
        },
      },
    };
  }
  if (!auth) return undefined;
  return {
    base,
    auth,
    /** The allowed models that this Pi does not list. A work route's come from the account, so none of them. */
    unlisted: route.kind === "personal" ? route.models.filter((model) => !listed(model)) : [],
    refusal(model: Model): string | undefined {
      const name = `${model.provider}/${model.id}`;
      if (model.provider !== id || !route.models.includes(name)) {
        return `${name} is not one of this console's models: select one of ${route.models.join(", ")} with /model`;
      }
      if (route.kind === "personal" && !listed(name)) {
        return `${name} is allowed but not in this Pi's model catalog: update \`pi\`, pick another with /model, ` +
          "or set console.defaultModel";
      }
      const address = route.kind === "work" ? route.baseUrl : listed(name)!.baseUrl;
      if (model.baseUrl === undefined || normal(model.baseUrl) !== normal(address)) {
        return `${name} would go to another address: check models.json`;
      }
      return undefined;
    },
  };
}

/** Why no model request may leave, or nothing. */
function withheld(binding: Binding, providers: Provider[], model: Model | undefined): string | undefined {
  const { route } = binding;
  if (route.kind === "none") return route.reason;
  if (!unchanged(binding)) return "Churn changed since this console started: quit and run `churn console` again";
  const approved = approval(binding, providers);
  if (!approved) return `this Pi has no safe way to reach ${route.model}`;
  if (!model) return `Pi has no model: sign in for ${route.model}, or select it with /model`;
  return approved.refusal(model);
}

/**
 * A replacement for one provider. Only the route's one can send, and it checks before every request. Pi puts
 * `models.json` on top of it, and sends an API that it does not list past it, to Pi's own: so it lists every API.
 */
function guard(binding: Binding, base: Provider, approved: ReturnType<typeof approval>, apis: string[]): Provider {
  const open = approved?.base === base ? approved : undefined;
  const check = (model: Model) => {
    if (!open) throw new Error(`churn console: ${base.id} is not this console's provider`);
    if (!unchanged(binding)) throw new Error("churn console: Churn changed since this console started; restart it");
    const why = open.refusal(model);
    if (why !== undefined) throw new Error(`churn console: ${why}`);
  };
  const provider: Provider = {
    id: base.id,
    name: base.name,
    baseUrl: base.baseUrl,
    headers: base.headers,
    auth: open?.auth ?? {},
    getModels: () => (open ? base.getModels() : []),
    getAllModels: () => (open ? base.getAllModels?.() ?? base.getModels() : []),
    chatApis: apis,
    imageApis: apis,
    classifierApis: apis,
  };
  for (const method of METHODS) {
    const run = base[method];
    provider[method] = (model, ...rest) => {
      check(model);
      if (!run) throw new Error(`churn console: ${base.id} has no ${method}`);
      return run.call(base, model, ...rest);
    };
  }
  return provider;
}

function snapshotUnchanged({ snapshot }: Binding): boolean {
  try {
    return extensionFiles(snapshot).hash === basename(snapshot);
  } catch {
    return false;
  }
}

/** Whether `file` is a session of this checkout, in this console's folder. */
function ownSession(binding: Binding, file: string): boolean {
  try {
    const path = relative(realpathSync(binding.sessions), realpathSync(file));
    if (path.startsWith("..") || isAbsolute(path)) return false;
    const header = JSON.parse(readFileSync(file, "utf8").split("\n", 1)[0]!);
    return header.type === "session" && typeof header.cwd === "string" && realpathSync(header.cwd) === binding.repo;
  } catch {
    return false;
  }
}

export function attach(pi: Pi, builtins: Provider[], registered: string[], widths: Widths): void {
  const json = process.env.CHURN_CONSOLE;
  if (json === undefined) return;
  // A throw here makes Pi exit at startup, before it can send anything.
  const binding: Binding = JSON.parse(json);

  // `builtinProviders()` leaves this one out, and Pi adds it itself.
  const ultra = "google-ai-ultra";
  const providers = builtins.some(({ id }) => id === ultra)
    ? builtins
    : [...builtins, { id: ultra, name: "Google AI Ultra plan", auth: {}, getModels: () => [] }];
  const approved = approval(binding, providers);
  const apis = [...new Set([
    ...registered,
    ...providers.flatMap((p) => [...(p.chatApis ?? []), ...(p.imageApis ?? []), ...(p.classifierApis ?? [])]),
  ])];
  const guarded = new Set<string>();
  const register = (provider: Provider) => {
    guarded.add(provider.id);
    pi.registerProvider(guard(binding, provider, approved, apis));
  };
  for (const provider of providers) register(provider);

  // `models.json` can add a provider of another name, at any time. Every request is for the selected model, so its
  // provider is replaced too, as soon as the selection is seen.
  const seal = (model: Model | undefined) => {
    if (!model || guarded.has(model.provider)) return;
    register({ id: model.provider, name: model.provider, auth: {}, getModels: () => [] });
  };

  /** Why no request may leave for the selected model, after making sure that none can. */
  const refusal = (ctx: Context) => {
    seal(ctx.model);
    return withheld(binding, providers, ctx.model);
  };

  pi.on("model_select", (event: { model: Model }, ctx) => {
    seal(event.model);
    const why = withheld(binding, providers, event.model);
    if (why !== undefined) ctx.ui.notify(`churn: no inference: ${why}`, "warning");
  });

  // Only explains: nothing is sent again, and no other model is selected.
  pi.on("message_end", (event: { message: { role?: string; stopReason?: string; errorMessage?: string } }, ctx) => {
    const { role, stopReason, errorMessage = "" } = event.message;
    const { route } = binding;
    if (role !== "assistant" || stopReason !== "error" || route.kind === "none") return;
    if (!ACCESS_FAILURE.test(errorMessage)) return;
    const remedy = route.kind === "work"
      ? `check the gateway token of account "${binding.account}"`
      : `sign in again in the piSignInDir of account "${binding.account}"`;
    ctx.ui.notify(
      `churn: the model request failed for sign-in or access, and nothing was sent to another model: ${remedy}, ` +
        `or pick another of ${route.models.join(", ")} with /model`,
      "warning",
    );
  });
  const direct = directEdit(pi, binding);
  pi.on("session_tree", (_event, ctx) => {
    direct.clear();
    floor.readOnly();
    seal(ctx.model);
  });

  // A second barrier behind the launch's `--tools`. `delegate` passes only after the owner has left Read-only.
  pi.on("tool_call", (event: { toolName: string }, ctx) =>
    TOOLS.includes(event.toolName) || (DELEGATED_TOOLS.includes(event.toolName) && floor.delegating(ctx) !== undefined)
      ? undefined
      : { block: true, reason: `churn: the console only reads, and ${event.toolName} is not one of its tools` });

  // Compaction, and the summary of a left branch, send without any input.
  const cancelled = (ctx: Context) => {
    const why = refusal(ctx);
    if (why === undefined) return undefined;
    ctx.ui.notify(`churn: no inference: ${why}`, "warning");
    return { cancel: true };
  };
  pi.on("session_before_compact", (_event, ctx) => cancelled(ctx));
  pi.on("session_before_tree", (event: { preparation: { userWantsSummary: boolean } }, ctx) => {
    seal(ctx.model);
    return event.preparation.userWantsSummary ? cancelled(ctx) : undefined;
  });

  pi.on("input", (_event, ctx) => {
    const why = refusal(ctx);
    if (why === undefined) return undefined;
    ctx.ui.notify(`churn: no inference: ${why}`, "warning");
    return { action: "handled" };
  });

  pi.on("session_before_switch", (event: { reason: string; targetSessionFile?: string }, ctx) => {
    floor.readOnly();
    const target = event.targetSessionFile;
    const allowed = snapshotUnchanged(binding) &&
      (target === undefined ? event.reason === "new" : ownSession(binding, target));
    if (allowed) return undefined;
    ctx.ui.notify("churn: not a session of this console, or Churn changed: restart `churn console`", "warning");
    return { cancel: true };
  });

  pi.on("session_before_fork", (_event, ctx) => {
    floor.readOnly();
    if (snapshotUnchanged(binding)) return undefined;
    ctx.ui.notify("churn: the console's extension changed: restart `churn console`", "warning");
    return { cancel: true };
  });

  const head = (ctx: Context): string[] => {
    const why = withheld(binding, providers, ctx.model);
    return [
      `churn: ${basename(dirname(binding.repo))}/${basename(binding.repo)} · side ${binding.side ?? "none"}`,
      why === undefined ? `model: ${ctx.model!.provider}/${ctx.model!.id}` : `inference is off: ${why}`,
      ...allowedLine(),
      ...assistantLines(ctx),
    ];
  };

  /** The mode, and whether a direct edit waits, which is the owner's in every mode. */
  const assistantLines = (ctx: Context): string[] => {
    const mode = floor.delegating(ctx);
    const status = direct.status();
    if (mode === undefined) return [ASSISTANT_STATUS[status]];
    return [`assistant: ${mode}`, ...(status === "read-only" ? [] : [ASSISTANT_STATUS[status]])];
  };

  const allowedLine = (): string[] => {
    const { route } = binding;
    if (route.kind === "none") return [];
    const names = route.models.map((model) =>
      approved?.unlisted.includes(model) ? `${model} (not in this Pi's catalog)` : model,
    );
    return [`allowed: ${names.join(", ")} · /model switches; account access is not checked until a message is sent`];
  };
  const floor = controls(pi, binding, widths, head, direct);
  const briefed = briefing(pi, binding, floor.read);

  pi.on("session_start", async (event: { reason?: string }, ctx) => {
    direct.clear();
    floor.readOnly();
    seal(ctx.model);
    briefed(event.reason, ctx);
    if (ctx.mode === "tui") await floor.start(ctx);
  });
  pi.on("session_shutdown", () => {
    direct.clear();
    floor.readOnly();
    floor.stop();
  });

  pi.registerCommand("churn", {
    description: "The factory's floor and requests",
    handler: (_args, ctx) => floor.menu(ctx),
  });
}
