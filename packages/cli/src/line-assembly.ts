// The shipped lane that changes a factory's own definition, and the reference that its workers get.
import { readFileSync } from "node:fs";
import type { FactoryDefinition } from "@churn/contracts";
import { DEFINITION_COMMAND } from "./validate-definition.ts";

export const LINE_ASSEMBLY = "line-assembly";

/** Whether work in `lane` is on the shipped route. A lane that only has its name is the project's own. */
export const isLineAssembly = ({ lanes }: FactoryDefinition, lane: string | null): boolean =>
  lane === LINE_ASSEMBLY && lanes?.[LINE_ASSEMBLY]?.checks.definition?.run === DEFINITION_COMMAND;

export const definitionReference = () =>
  readFileSync(new URL("../assets/factory-definition.md", import.meta.url), "utf8");
