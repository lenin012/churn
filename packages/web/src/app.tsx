import type { ItemResponse, JournalEvent, RoomEntry } from "@sf/contracts";
import { useCallback, useEffect, useReducer, useState } from "preact/hooks";
import { commandSender, connectLive, getJson, itemPath, type Connection } from "./api.ts";
import { shortcut } from "./keys.ts";
import { apply, emptyView, neighbor, type Selection, type View } from "./state.ts";
import type { Act } from "./views/attention.tsx";
import { Conversation } from "./views/conversation.tsx";
import { Detail } from "./views/detail.tsx";
import { Sidebar } from "./views/sidebar.tsx";

const banner: Record<Connection, string | undefined> = {
  connecting: "Connecting…",
  open: undefined,
  lost: "Disconnected. What you see may be old; reconnecting…",
  signed_out: "Not signed in. Run `sf ui` to open a new link.",
};

const send = commandSender((input, init) => fetch(input, init));

export function App() {
  const [view, update] = useReducer(apply, emptyView);
  const [connection, setConnection] = useState<Connection>("connecting");
  const [chosen, select] = useState<Selection>();
  const [failure, setFailure] = useState<string>();

  const first = Object.keys(view.factories)[0];
  const known = chosen && (chosen.item ? view.items[chosen.item] : view.factories[chosen.factory]);
  const selected = known ? chosen : first === undefined ? undefined : { factory: first };
  const item = selected?.item ? view.items[selected.item] : undefined;
  const launch = item?.runs.at(-1)?.terminal?.name;
  const needing = Object.values(view.items).filter((other) => other.attention).length;

  useEffect(
    () =>
      connectLive({
        open: () => new WebSocket(`ws://${location.host}/api/live`),
        receive: update,
        status: setConnection,
        signedOut: async () => (await fetch("/api/state").catch(() => undefined))?.status === 401,
      }),
    [],
  );

  const report = (error: Error) => setFailure(error.message);

  useEffect(() => {
    if (!item) return;
    getJson<ItemResponse>(itemPath(item.id)).then((response) => update({ type: "details", response }), report);
  }, [item?.id, launch, view.generation]);

  useEffect(() => {
    if (!item) return;
    getJson<{ events: JournalEvent[] }>(`${itemPath(item.id)}/events?after=0`).then(
      ({ events }) => update({ type: "events", item: item.id, events }),
      report,
    );
  }, [item?.id, view.generation]);

  const room = selected && !selected.item ? selected.factory : undefined;
  useEffect(() => {
    if (!room) return;
    getJson<{ entries: RoomEntry[] }>(`/api/factories/${encodeURIComponent(room)}/entries?limit=200`).then(
      ({ entries }) => update({ type: "entries", factory: room, entries }),
      report,
    );
  }, [room, view.generation]);

  useEffect(() => setFailure(undefined), [selected?.factory, selected?.item, view.generation]);

  useEffect(() => {
    document.title = needing ? `(${needing}) software-factories` : "software-factories";
  }, [needing]);

  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      const name = shortcut({
        key: event.key,
        typing: target.matches("input, textarea"),
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
      });
      if (!name || !selected) return;
      event.preventDefault();
      if (name === "next") select(neighbor(view, selected, 1));
      if (name === "previous") select(neighbor(view, selected, -1));
      if (name === "write") document.querySelector<HTMLElement>("textarea.message")?.focus();
      if (name === "answer") document.querySelector<HTMLElement>(".attention button")?.focus();
      if (name === "copy") document.querySelector<HTMLElement>("#copy")?.click();
      if (name === "leave") target.blur();
    };
    addEventListener("keydown", press);
    return () => removeEventListener("keydown", press);
  });

  const act: Act = useCallback(async (command) => {
    try {
      const result = await send(command);
      setFailure(result.ok ? undefined : result.message);
      return result.ok;
    } catch (error) {
      report(error as Error);
      return false;
    }
  }, []);

  return <Layout view={view} selected={selected} notice={failure ?? banner[connection]} select={select} act={act} />;
}

export function Layout(props: {
  view: View;
  selected: Selection | undefined;
  notice: string | undefined;
  select: (selection: Selection) => void;
  act: Act;
}) {
  const { view, selected, notice, select, act } = props;
  const item = selected?.item ? view.items[selected.item] : undefined;
  return (
    <>
      {notice && (
        <p class="notice" role="status">
          {notice}
        </p>
      )}
      <div class={item ? "columns" : "columns room"}>
        <Sidebar view={view} selected={selected ?? { factory: "" }} select={select} />
        {selected && <Conversation view={view} selected={selected} select={select} act={act} />}
        {item && (
          <Detail
            key={item.id}
            item={item}
            events={view.events[item.id] ?? []}
            direction={view.directions[item.id]}
            attach={view.attach[item.id]}
          />
        )}
      </div>
    </>
  );
}
