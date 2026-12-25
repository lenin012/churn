import assert from "node:assert/strict";
import test from "node:test";
import type { FactoryDefinition } from "@sf/contracts";
import { setupChecks } from "../src/index.ts";

test("setupChecks names each distinct command of the roles, with 15 minutes", () => {
	const roles = { plan: { setupCommands: ["a"] }, implement: { setupCommands: ["a", "b"] } };
	assert.deepEqual(setupChecks({ roles } as unknown as FactoryDefinition), {
		"setup-1": { line: "a", timeoutMinutes: 15 },
		"setup-2": { line: "b", timeoutMinutes: 15 },
	});
});
