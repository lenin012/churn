import type { Tx } from "@earendil-works/pi-durable";
import type { ItemId } from "@sf/contracts";
import { DaemonDoc, SlotGranted, type DaemonState, type SlotRequest } from "./docs.ts";

function free(daemon: DaemonState, request: SlotRequest, maxWorkers: number) {
	const inFactory = daemon.holders.filter((holder) => holder.factory === request.factory).length;
	return daemon.holders.length < maxWorkers && inFactory < request.limit;
}

/** Takes a slot or joins the queue. A repeat changes nothing; true when a queue entry was added. */
export async function claimSlot(tx: Tx, request: SlotRequest, maxWorkers: number): Promise<boolean> {
	const daemon = await tx.doc(DaemonDoc);
	if ([...daemon.holders, ...daemon.queue].some((entry) => entry.item === request.item)) return false;
	if (free(daemon, request, maxWorkers)) {
		daemon.holders.push(request);
		return false;
	}
	daemon.queue.push(request);
	return true;
}

/** Frees the item's slot or place in the queue, and grants what became free. */
export async function releaseSlot(tx: Tx, item: ItemId, maxWorkers: number): Promise<void> {
	const daemon = await tx.doc(DaemonDoc);
	for (const list of [daemon.holders, daemon.queue]) {
		const index = list.findIndex((entry) => entry.item === item);
		if (index >= 0) list.splice(index, 1);
	}
	for (let index = 0; index < daemon.queue.length; index++) {
		const next = { ...daemon.queue[index]! };
		if (!free(daemon, next, maxWorkers)) continue;
		daemon.queue.splice(index--, 1);
		daemon.holders.push(next);
		await tx.signal(daemon.items[next.item]!.task, SlotGranted, next.key, { granted: true });
	}
}
