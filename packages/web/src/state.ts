import type {
  Direction, FactoryId, FactoryView, ItemId, ItemResponse, JournalEvent, Live, RoomEntry, WorkItem,
} from "@sf/contracts";

export interface View {
  generation: number; // hellos received; data fetched over HTTP is stale when it changes
  factories: Record<FactoryId, FactoryView>;
  items: Record<ItemId, WorkItem>;
  entries: Record<FactoryId | ItemId, RoomEntry[]>; // a room by factory id, a thread by item id; a room also holds its items' entries
  events: Record<ItemId, JournalEvent[]>;
  directions: Record<ItemId, Direction | undefined>;
  attach: Record<ItemId, string | undefined>;
}

export type Update =
  | Live
  | { type: "entries"; factory: FactoryId; entries: RoomEntry[] }
  | { type: "details"; response: ItemResponse }
  | { type: "events"; item: ItemId; events: JournalEvent[] };

export interface Selection {
  factory: FactoryId;
  item?: ItemId;
}

export const emptyView: View = {
  generation: 0, factories: {}, items: {}, entries: {}, events: {}, directions: {}, attach: {},
};

export function apply(view: View, update: Update): View {
  switch (update.type) {
    case "hello":
      // Whatever was sent while disconnected is missing, so nothing fetched earlier is kept.
      return {
        ...emptyView,
        generation: view.generation + 1,
        factories: byId(update.state.factories),
        items: byId(update.state.items),
      };
    case "factory":
      return { ...view, factories: { ...view.factories, [update.factory.id]: update.factory } };
    case "item":
      return { ...view, items: { ...view.items, [update.item.id]: update.item } };
    case "entry":
    {
      const room = withEntries(view, update.factory, [update.entry]);
      return update.entry.item ? withEntries(room, update.entry.item, [update.entry]) : room;
    }
    case "entries":
      return withEntries(view, update.factory, update.entries);
    case "event":
      return withEvents(view, update.item, [...(view.events[update.item] ?? []), update.event]);
    case "events":
      return withEvents(view, update.item, [...update.events, ...(view.events[update.item] ?? [])]);
    case "direction":
      return { ...view, directions: { ...view.directions, [update.item]: update.direction } };
    case "details": {
      const { item, entries, direction, attach } = update.response;
      const known = view.items[item.id];
      // A live message can overtake the response that was asked for before it.
      const newest = known && known.updatedAt > item.updatedAt ? known : item;
      return withEntries(
        {
          ...view,
          items: { ...view.items, [item.id]: newest },
          directions: { ...view.directions, [item.id]: direction },
          attach: { ...view.attach, [item.id]: attach },
        },
        item.id,
        entries,
      );
    }
  }
}

function byId<T extends { id: string }>(list: T[]): Record<string, T> {
  return Object.fromEntries(list.map((value) => [value.id, value]));
}

function withEntries(view: View, conversation: string, added: RoomEntry[]): View {
  // The contract does not say that ids are unique across a room and its threads.
  const merged = new Map(
    [...(view.entries[conversation] ?? []), ...added].map((entry) => [`${entry.item ?? ""}#${entry.id}`, entry]),
  );
  const entries = [...merged.values()].sort((a, b) => a.at.localeCompare(b.at) || a.id - b.id);
  return { ...view, entries: { ...view.entries, [conversation]: entries } };
}

/** The first event of each key wins, as in the journal. */
function withEvents(view: View, item: ItemId, all: JournalEvent[]): View {
  const first = new Map<string, JournalEvent>();
  for (const event of all) if (!first.has(event.key)) first.set(event.key, event);
  const events = [...first.values()].sort((a, b) => a.at.localeCompare(b.at));
  return { ...view, events: { ...view.events, [item]: events } };
}

export function isClosed(item: WorkItem): boolean {
  return item.status === "done" || item.status === "cancelled";
}

/** Needing the owner first, longest waiting on top; then open items, then closed ones, latest change on top. */
export function sortedItems(view: View): WorkItem[] {
  const rank = (item: WorkItem) => (item.attention ? 0 : isClosed(item) ? 2 : 1);
  return Object.values(view.items).sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.attention ? a.updatedAt.localeCompare(b.updatedAt) : b.updatedAt.localeCompare(a.updatedAt)),
  );
}

/** One line saying where the worker is heading, if its direction is known. */
export function heading(direction: Direction | undefined): string | undefined {
  const todo = direction?.todos.find((entry) => entry.status === "in_progress");
  return todo?.text ?? direction?.lastMessage?.split("\n")[0];
}

/** The rooms and then the items, in the order the sidebar lists them. */
export function neighbor(view: View, selected: Selection, by: 1 | -1): Selection {
  const order: Selection[] = [
    ...Object.keys(view.factories).map((factory) => ({ factory })),
    ...sortedItems(view).map((item) => ({ factory: item.factory, item: item.id })),
  ];
  const at = order.findIndex((entry) => entry.factory === selected.factory && entry.item === selected.item);
  return order[Math.max(0, Math.min(order.length - 1, at + by))] ?? selected;
}
