// The owner console inside Pi (ADR 0075): the guard on every model request, the floor and `/churn`. Its providers are
// the gate; a handler only explains. `extension.ts` calls this with Pi's built-in providers.
import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, relative } from "node:path";
import { type Binding, extensionFiles, fingerprint } from "./binding.ts";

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

export interface Context {
  mode: string;
  model?: Model;
  ui: {
    notify(message: string, type: "info" | "warning"): void;
    setWidget(key: string, lines: string[]): void;
    select(title: string, options: string[]): Promise<string | undefined>;
  };
}

export interface Pi {
  registerProvider(provider: Provider): void;
  registerCommand(name: string, options: { description: string; handler(args: string, ctx: Context): Promise<void> }): void;
  on(event: string, handler: (event: any, ctx: Context) => unknown): void;
  exec(
    command: string,
    args: string[],
    options: { cwd: string; timeout: number },
  ): Promise<{ stdout: string; stderr: string; code: number }>;
}

const unchanged = (binding: Binding) => fingerprint(binding) === binding.fingerprint;

const normal = (url: string | undefined) => (url && URL.canParse(url) ? new URL(url).href.replace(/\/+$/, "") : url);

/** The provider of the route, and whether a model is one that the route allows. */
function approval(binding: Binding, providers: Provider[]) {
  const { route } = binding;
  if (route.kind === "none") return undefined;
  const id = route.kind === "personal" ? "openai-codex" : "anthropic";
  const base = providers.find((provider) => provider.id === id);
  if (!base) return undefined;
  const names = route.kind === "personal" ? [route.model] : route.models;
  const address = (model: Model) =>
    route.kind === "work" ? route.baseUrl : (base.getAllModels?.() ?? base.getModels()).find((m) => m.id === model.id)?.baseUrl;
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
    allows: (model: Model) =>
      model.provider === id && names.includes(`${id}/${model.id}`) && model.baseUrl !== undefined &&
      normal(model.baseUrl) === normal(address(model)),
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
  if (!approved.allows(model)) {
    return `${model.provider}/${model.id} is not this console's model: select ${route.model} with /model`;
  }
  return undefined;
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
    if (!open.allows(model)) throw new Error(`churn console: ${model.provider}/${model.id} is not approved`);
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

/** The floor's counts, as `churn driver-floor` reports them. A failed read throws. */
async function counts(pi: Pi, { churn, repo }: Binding): Promise<string> {
  const { stdout, stderr, code } = await pi.exec(churn, ["driver-floor", "--repo", repo, "--json"], {
    cwd: repo,
    timeout: 30_000,
  });
  if (code !== 0) throw new Error(stderr.trim().split("\n")[0] || `churn exited with ${code}`);
  const floor = JSON.parse(stdout);
  if (floor.repo !== repo) throw new Error(`the answer is of another repository, ${floor.repo}`);
  const asked = floor.requests.filter((request: { state: string }) => request.state === "asked");
  return `waiting ${floor.waiting.length} · running ${floor.running.length} · asked ${asked.length}`;
}

export function attach(pi: Pi, builtins: Provider[], registered: string[]): void {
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

  pi.on("model_select", (event: { model: Model }) => seal(event.model));
  pi.on("session_tree", (_event, ctx) => seal(ctx.model));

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
    const target = event.targetSessionFile;
    const allowed = snapshotUnchanged(binding) &&
      (target === undefined ? event.reason === "new" : ownSession(binding, target));
    if (allowed) return undefined;
    ctx.ui.notify("churn: not a session of this console, or Churn changed: restart `churn console`", "warning");
    return { cancel: true };
  });

  pi.on("session_before_fork", (_event, ctx) => {
    if (snapshotUnchanged(binding)) return undefined;
    ctx.ui.notify("churn: the console's extension changed: restart `churn console`", "warning");
    return { cancel: true };
  });

  const summary = async (ctx: Context): Promise<string[]> => {
    const why = withheld(binding, providers, ctx.model);
    let floor: string;
    try {
      floor = await counts(pi, binding);
    } catch (error) {
      floor = `the floor could not be read: ${(error as Error).message}`;
    }
    return [
      `churn: ${basename(dirname(binding.repo))}/${basename(binding.repo)} · side ${binding.side ?? "none"}`,
      why === undefined ? `model: ${ctx.model!.provider}/${ctx.model!.id}` : `inference is off: ${why}`,
      floor,
    ];
  };

  pi.on("session_start", async (_event, ctx) => {
    seal(ctx.model);
    if (ctx.mode === "tui") ctx.ui.setWidget("churn", await summary(ctx));
  });

  pi.registerCommand("churn", {
    description: "The factory's floor",
    async handler(_args, ctx) {
      for (;;) {
        const lines = await summary(ctx);
        ctx.ui.setWidget("churn", lines);
        if ((await ctx.ui.select(lines.join("\n"), ["Refresh", "Close"])) !== "Refresh") return;
      }
    },
  });
}
