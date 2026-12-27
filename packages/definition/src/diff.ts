import { isDeepStrictEqual } from "node:util";
import type { Change, FactoryDefinition } from "@churn/contracts";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Objects are compared key by key; a list is one value. */
export function diffDefinitions(before: FactoryDefinition, after: FactoryDefinition): Change[] {
  const changes: Change[] = [];
  const walk = (a: Record<string, unknown>, b: Record<string, unknown>, prefix: string): void => {
    for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      const path = prefix + key;
      const [x, y] = [a[key], b[key]];
      if (!Object.hasOwn(a, key)) changes.push({ kind: "add", path, after: y });
      else if (!Object.hasOwn(b, key)) changes.push({ kind: "remove", path, before: x });
      else if (isObject(x) && isObject(y)) walk(x, y, `${path}.`);
      else if (!isDeepStrictEqual(x, y)) changes.push({ kind: "change", path, before: x, after: y });
    }
  };
  walk({ ...before }, { ...after }, "");
  return changes;
}
