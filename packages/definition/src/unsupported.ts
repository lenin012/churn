import type { Problem } from "@churn/contracts";
import type { Document } from "./documents.ts";
import { pointer } from "./schemas.ts";

const arch = process.arch === "arm64" ? "aarch64" : "x86_64";

/** ADR 0004: a feature whose absence would weaken a limit or change what runs is an error; an inactive one warns. */
export function unsupportedProblems(documents: Document[]): Problem[] {
  const problems: Problem[] = [];
  for (const { file, kind, data } of documents) {
    const error = (path: string, message: string) => problems.push({ level: "error", file, path, message });
    const warn = (path: string, message: string) => problems.push({ level: "warning", file, path, message });
    const reject = (object: any, at: string, ...keys: string[]) => {
      for (const key of keys) {
        if (object?.[key] !== undefined) error(at + pointer(key), `${key} is not supported`);
      }
    };

    const hookSources = (sources: unknown, at: string) => {
      for (const [i, source] of (Array.isArray(sources) ? sources : []).entries()) {
        const here = at + pointer("hooks", i);
        reject(source, here, "repository", "allowDeferred");
        if (source?.format !== undefined && source.format !== "claude-code")
          error(here + "/format", `hook format "${source.format}" is not supported`);
        if (source?.strict === true) error(here + "/strict", "strict: true is not supported");
        if (source?.onAsk === "fail_run") error(here + "/onAsk", "onAsk: fail_run is not supported");
      }
    };

    const blueprint = (value: any, at: string) => {
      reject(value, at, "extends");
      for (const [name, stage] of Object.entries<any>(value?.stages ?? {})) {
        const here = at + pointer("stages", name);
        reject(stage, here, "extends");
        for (const key of ["start", "stages"]) {
          if (stage?.[key] !== undefined) error(here + pointer(key), "nested blueprint scopes are not supported");
        }
      }
    };

    reject(data, "", "extends");
    if (kind === "factory") {
      reject(data, "", "networkPolicy", "cloudProviders", "agentDefaults");
      hookSources(data.hooks, "");
      hookSources(data.workerDefaults?.hooks, "/workerDefaults");
      blueprint(data.blueprint, "/blueprint");
      for (const [id, lane] of Object.entries<any>(data["x-churn"]?.lanes ?? {}))
        blueprint(lane?.blueprint, pointer("x-churn", "lanes", id, "blueprint"));
      if (Array.isArray(data.repositories) && data.repositories.length !== 1)
        error("/repositories", "exactly one repository is supported");
      if (data.integrations !== undefined) warn("/integrations", "integrations are not active in this version");
    }
    if (kind === "worker") {
      reject(data, "", "networkPolicy", "requiredRepos");
      hookSources(data.hooks, "");
    }
    if (kind === "automation") reject(data, "", "requiredRepos");
    if (kind === "runner") {
      // The spec's default OS is linux, so a runner must say macos.
      if (data.platform?.os !== "macos") error("/platform/os", "only macos runners are supported");
      else if (data.platform.arch !== undefined && data.platform.arch !== arch)
        error("/platform/arch", `this machine is ${arch}`);
      if (data.capabilities?.computerUse) error("/capabilities/computerUse", "computerUse is not supported");
    }
    if (kind === "scorer" || kind === "automation" || kind === "webhook")
      warn("", `${kind}s are not active in this version`);
  }
  return problems;
}
