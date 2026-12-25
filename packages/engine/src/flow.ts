import { createHash } from "node:crypto";
import type { CheckRecord, FactoryDefinition, ItemCheckpoint, ItemStatus, RunRecord, Stage, WorkItem } from "@sf/contracts";

export const RESERVED = ["needs_input", "failed"];

/** The words a worker of this stage may report. */
export function allowedOutcomes(stage: Stage): string[] {
	const words = [...stage.to.flatMap((edge) => edge.outcomes), ...(stage.gate?.openOn ?? [])];
	return [...words.filter((word) => !stage.gate?.answers.includes(word)), ...RESERVED];
}

export function implementingStage(item: WorkItem, definition: FactoryDefinition): string {
	const written = item.runs.findLast((run) => definition.roles[run.role]?.permissions.access === "write");
	return written?.stage ?? item.stage!;
}

export function latestRun(item: WorkItem, stage: string, attempt: number): RunRecord {
	return item.runs.find((run) => run.stage === stage && run.attempt === attempt)!;
}

export function passedOn(item: WorkItem, check: string, commit: string): boolean {
	return item.checks.some((record) => record.check === check && record.commit === commit && record.status === "passed");
}

const roundOf = (record: CheckRecord) => Number(record.id.split("/")[2]);

export function roundRecords(item: WorkItem, round: number): CheckRecord[] {
	return item.checks.filter((record) => roundOf(record) === round);
}

/** Marks the running records as failed, without an exit code, and returns them. */
export function failRunning(item: WorkItem, at: string): CheckRecord[] {
	const running = item.checks.filter((record) => record.status === "running");
	return running.map((record) => ({ ...record, status: "failed", endedAt: at }));
}

export function saveRecords(item: WorkItem, records: CheckRecord[]): void {
	for (const record of records) item.checks[item.checks.findIndex((r) => r.id === record.id)] = { ...record };
}

/** Round 0 is the setup commands. A round number is never used twice. */
export function nextRound(item: WorkItem, first: number): number {
	return Math.max(first, ...item.checks.map((record) => roundOf(record) + 1));
}

/** Every role's setup commands, once each, as the checks `setup-<n>`. */
export function setupChecks(definition: FactoryDefinition): Record<string, { line: string; timeoutMinutes: number }> {
	const lines = [...new Set(Object.values(definition.roles).flatMap((role) => role.setupCommands))];
	return Object.fromEntries(lines.map((line, index) => [`setup-${index + 1}`, { line, timeoutMinutes: 15 }]));
}

export function sessionId(item: string, stage: string): string {
	const hex = createHash("sha256").update(`${item}/${stage}/1`).digest("hex");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function branchName(item: string, title: string): string {
	const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40).replace(/^-|-$/g, "");
	return `sf/${item}-${slug || "work"}`;
}

/** Undefined keeps the status the item has. */
export function statusOf(next: ItemCheckpoint): ItemStatus | undefined {
	switch (next.phase) {
		case "prepare":
		case "awaitSetup":
		case "claimSlot":
			return "queued";
		case "dispatch":
		case "awaitRun":
			return "running";
		case "commitWork":
		case "startChecks":
		case "awaitChecks":
			return "checking";
		case "awaitGate":
			return "waiting";
		case "integrate":
			return "merging";
		case "hold":
			return next.status;
		default:
			return undefined;
	}
}
