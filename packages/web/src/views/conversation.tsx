import type { ItemControl, RoomEntry, WorkItem } from "@sf/contracts";
import { useLayoutEffect, useRef } from "preact/hooks";
import { isClosed, sortedItems, type Selection, type View } from "../state.ts";
import { clock } from "../timeline.ts";
import { AttentionCard, cardKey, type Act } from "./attention.tsx";
import { MessageBox } from "./input.tsx";

export function Conversation(props: { view: View; selected: Selection; select: (selection: Selection) => void; act: Act }) {
  const { view, selected, act } = props;
  const item = selected.item ? view.items[selected.item] : undefined;
  const factory = view.factories[selected.factory];
  const entries = view.entries[item?.id ?? selected.factory] ?? [];
  const waiting = sortedItems(view).filter((other) => other.attention && other.factory === selected.factory);

  return (
    <main>
      {item ? (
        <ItemHeader item={item} act={act} />
      ) : (
        <header>
          <h2>{factory?.name} · room</h2>
        </header>
      )}
      <div class="scroll">
        {item ? (
          <AttentionCard key={cardKey(item)} item={item} act={act} />
        ) : (
          waiting.map((other) => (
            <div key={cardKey(other)}>
              <AttentionCard item={other} act={act} />
              <button class="open" onClick={() => props.select({ factory: other.factory, item: other.id })}>
                open {other.id}: {other.title}
              </button>
            </div>
          ))
        )}
        <Entries
          key={item?.id ?? selected.factory}
          entries={entries}
          open={item ? undefined : (id) => props.select({ factory: selected.factory, item: id })}
        />
      </div>
      <MessageBox
        key={item?.id ?? selected.factory}
        placeholder={
          item
            ? `Message the worker on ${item.id}, or a /command`
            : factory?.foreman
              ? "Message the foreman, or a /command (/work <title>, /help)"
              : "/work <title>, /help"
        }
        send={(text) => act({ type: "room.say", factory: selected.factory, ...(item && { item: item.id }), text })}
      />
    </main>
  );
}

function ItemHeader(props: { item: WorkItem; act: Act }) {
  const { item, act } = props;
  const control = (type: "pause" | "resume" | "retry" | "cancel") => () => {
    // A cancelled item cannot be resumed.
    if (type === "cancel" && !confirm(`Cancel ${item.id}?`)) return;
    void act({ type: "item.control", item: item.id, control: { type } satisfies ItemControl });
  };
  return (
    <header>
      <h2>
        {item.id} {item.title}
      </h2>
      <p class="meta">
        {item.status}
        {item.stage && ` · ${item.stage}`} · {item.branch}
        {item.mergedAs && ` · merged as ${item.mergedAs.slice(0, 7)}`}
      </p>
      {!isClosed(item) && (
        <div class="actions">
          {item.status === "paused" ? (
            <button onClick={control("resume")}>resume</button>
          ) : (
            item.status !== "blocked" && <button onClick={control("pause")}>pause</button>
          )}
          <button onClick={control("retry")}>retry</button>
          <button onClick={control("cancel")}>cancel</button>
        </div>
      )}
      {item.body && (
        <details key={item.id}>
          <summary>description</summary>
          <pre>{item.body}</pre>
        </details>
      )}
    </header>
  );
}

function Entries(props: { entries: RoomEntry[]; open: ((item: string) => void) | undefined }) {
  const end = useRef<HTMLDivElement>(null);
  const last = props.entries.at(-1)?.id;
  useLayoutEffect(() => end.current?.scrollIntoView?.({ block: "nearest" }), [last]);
  return (
    <div>
      {props.entries.map((entry) => (
        <article key={`${entry.item}#${entry.id}`}>
          <span class="meta" title={entry.at}>
            {clock(entry.at)} {entry.from}
          </span>
          {props.open && entry.item && (
            <button class="link" onClick={() => props.open!(entry.item!)}>
              {entry.item}
            </button>
          )}
          <pre>{entry.text}</pre>
        </article>
      ))}
      <div ref={end} />
    </div>
  );
}
