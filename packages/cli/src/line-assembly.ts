// The shipped lane that changes a factory's own definition, and the reference that its workers get.
import { readFileSync } from "node:fs";
import type { FactoryDefinition } from "@churn/contracts";
import { DEFINITION_COMMAND } from "./validate-definition.ts";

export const LINE_ASSEMBLY = "line-assembly";

/** Whether work in `lane` is on the shipped route. A lane that only has its name is the project's own. */
export const isLineAssembly = ({ lanes }: FactoryDefinition, lane: string | null): boolean =>
  lane === LINE_ASSEMBLY && lanes?.[LINE_ASSEMBLY]?.checks.definition?.run === DEFINITION_COMMAND;

/** Refuses to make work on the shipped route outside Hand in. */
export function assertNotLineAssembly(definition: FactoryDefinition, lane: string | null): void {
  if (!isLineAssembly(definition, lane)) return;
  throw new Error(`lane "${LINE_ASSEMBLY}" takes work only from Hand in: ask for it with \`churn curate new\`, ` +
    "then hand in the draft");
}

export const definitionReference = () =>
  readFileSync(new URL("../assets/factory-definition.md", import.meta.url), "utf8");
