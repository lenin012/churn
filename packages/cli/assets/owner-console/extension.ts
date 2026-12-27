// The owner console's extension (ADR 0075). `churn console` loads a private copy of this folder into Pi.
// @ts-ignore Pi supplies it to its extensions; it is not a dependency of this package.
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
// @ts-ignore As above.
import { getApiProviders } from "@earendil-works/pi-ai/compat";
import { attach, type Pi } from "./attach.ts";

export default function ownerConsole(pi: Pi) {
  attach(pi, builtinProviders(), getApiProviders().map(({ api }: { api: string }) => api));
}
