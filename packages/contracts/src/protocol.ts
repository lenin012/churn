import type { Direction } from "./agent.ts";
import type { DefinitionHash, FactoryId } from "./definition.ts";
import type { JournalEvent } from "./journal.ts";
import type { ItemControl, ItemId, WorkItem } from "./work.ts";

export type Command =
  | { type: "work.create"; factory: FactoryId; title: string; body: string }
  | { type: "item.control"; item: ItemId; control: ItemControl }
  | { type: "gate.answer"; item: ItemId; key: string; answer: string; note?: string } // owner only
  | { type: "prompt.answer"; item: ItemId; run: string; keys: string[] } // owner only
  | { type: "room.say"; factory: FactoryId; item?: ItemId; text: string } // with item: a thread; text may be a slash command
  | { type: "definition.apply"; factory: FactoryId; hash: DefinitionHash }; // owner only

export type CommandResult =
  | { ok: true; item?: ItemId }
  | { ok: false; error: "not_found" | "invalid" | "stale" | "not_allowed"; message: string };

/** An entry in a room or thread, as the UI shows it. */
export interface RoomEntry {
  id: number;
  at: string;
  from: "owner" | "foreman" | "daemon" | "worker";
  text: string;
  item?: ItemId;
}

export interface FactoryView {
  id: FactoryId;
  name: string;
  path: string;
  applied?: DefinitionHash;
  foreman: boolean; // a model credential is configured
}

// HTTP. Every request needs the token: cookie `sf_token`, or `Authorization: Bearer`.
//   GET  /api/state                          -> StateResponse
//   GET  /api/items/:id                      -> ItemResponse
//   GET  /api/items/:id/events?after=<n>     -> { events: JournalEvent[]; next: number }
//   GET  /api/items/:id/diff                 -> text/plain
//   GET  /api/items/:id/checks/:n/:check     -> text/plain
//   GET  /api/factories/:id/entries?limit=<n> -> { entries: RoomEntry[] }
//   POST /api/commands   CommandRequest      -> CommandResult (200, also when ok is false)
//   GET  /login?code=<one-time code>         -> sets the cookie, redirects to /
//   WS   /api/live                           -> Live messages, server to client only
export interface StateResponse { factories: FactoryView[]; items: WorkItem[] } // open items, and those closed in the last 7 days
export interface ItemResponse { item: WorkItem; entries: RoomEntry[]; direction?: Direction; attach?: string }
export interface CommandRequest { id: string; command: Command }

export type Live =
  | { type: "hello"; state: StateResponse } // first message on every connection
  | { type: "factory"; factory: FactoryView }
  | { type: "item"; item: WorkItem }
  | { type: "entry"; factory: FactoryId; entry: RoomEntry }
  | { type: "event"; item: ItemId; event: JournalEvent }
  | { type: "direction"; item: ItemId; direction: Direction };
