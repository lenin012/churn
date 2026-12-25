import { defineDoc, defineSignal } from "@earendil-works/pi-durable";
import { int, lit, obj, opt, str, union, unsafe } from "@earendil-works/pi-schema";
import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import type { CommandResult, DefinitionHash, FactoryId, ItemControl, ItemId, RunId, WorkItem } from "@sf/contracts";

/** pi-durable stores JSON object types; interfaces from the contracts need this mapping. */
// Branded ids are numbers with a type brand, so primitives are matched first.
export type Stored<T> = T extends string | number | boolean | null | undefined ? T : T extends object ? { -readonly [K in keyof T]: Stored<T[K]> } : T;

export interface SlotRequest { item: ItemId; factory: FactoryId; limit: number; key: string }

type Daemon = {
	factories: Record<FactoryId, { room: ConversationId }>;
	items: Record<ItemId, { factory: FactoryId; thread: ConversationId; task: TaskId }>;
	holders: SlotRequest[];
	queue: SlotRequest[];
	commands: Record<string, Stored<CommandResult>>;
};

export type DaemonState = Stored<Daemon>;

export type FactoryState = { applied?: DefinitionHash; items: number };

/** What the task needs to remember about an item and the contract's WorkItem has no field for. */
export type ItemState = {
	seq: number; // counts checkpoint changes; makes journal and message keys stable across a rerun
	queued: number; // slot keys used, so that no signal key is slept on twice
	feedback?: string;
	lostLaunch?: number; // the latest launch that was lost, until a turn is seen
};

const checkpointWhen = (_value: unknown, _ops: unknown, info: { deltasSinceBase: number }) => info.deltasSinceBase >= 20;
const latest = { version: 1, scope: "conversation", history: "latest", fork: "initial", checkpointWhen } as const;

export const DaemonDoc = defineDoc<DaemonState>({
	kind: "sf.daemon",
	version: 1,
	scope: "session",
	initial: () => ({ factories: {}, items: {}, holders: [], queue: [], commands: {} }),
	checkpointWhen,
});
export const FactoryDoc = defineDoc<FactoryState>({ ...latest, kind: "sf.factory", initial: () => ({ items: 0 }) });
export const ItemDoc = defineDoc<Stored<WorkItem>>({
	...latest,
	kind: "sf.item",
	initial: () => ({}) as Stored<WorkItem>,
});
export const ItemStateDoc = defineDoc<ItemState>({ ...latest, kind: "sf.item-state", initial: () => ({ seq: 0, queued: 0 }) });

export const RunDone = defineSignal({
	name: "sf.run",
	version: 1,
	schema: obj({ runId: str(), launch: int(), ended: union([lit("reported"), lit("no_report"), lit("lost")]) }),
});
export const CheckDone = defineSignal({
	name: "sf.check",
	version: 1,
	schema: obj({ id: str(), status: union([lit("passed"), lit("failed"), lit("timed_out")]), exitCode: opt(int()) }),
});
export const GateAnswer = defineSignal({ name: "sf.gate", version: 1, schema: obj({ answer: str(), note: opt(str()) }) });
export const Control = defineSignal({
	name: "sf.control",
	version: 1,
	schema: obj({ control: unsafe<ItemControl>({ type: "object" }) }),
});
export const SlotGranted = defineSignal({ name: "sf.slot", version: 1, schema: obj({ granted: lit(true) }) });

export interface Message {
	at: string;
	from: "owner" | "foreman" | "daemon" | "worker";
	text: string;
	factory: FactoryId;
	item?: ItemId;
}

export const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export const runKey = (runId: RunId, launch: number) => `${runId}#${launch}`;
