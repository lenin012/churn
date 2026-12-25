import { PROMPT_KEYS, type Command, type WorkItem } from "@sf/contracts";
import { useState } from "preact/hooks";

export type Act = (command: Command) => Promise<boolean>;

const promptKeys = ["enter", "esc", "up", "down", "1", "2", "3"];

/** Changes with the question, so that what was typed for one is never sent with the next. */
export function cardKey(item: WorkItem): string {
  const attention = item.attention;
  return attention && attention.kind !== "blocked" ? `${item.id} ${attention.key}` : item.id;
}

/** What one item needs from the owner, with the controls that answer it. */
export function AttentionCard(props: { item: WorkItem; act: Act }) {
  const { item, act } = props;
  const attention = item.attention;
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [unknown, setUnknown] = useState<string[]>([]);
  if (!attention) return null;

  const send = async (command: Command) => {
    setSending(true);
    if (await act(command)) setText("");
    setSending(false);
  };
  const field = (label: string) => (
    <input aria-label={label} placeholder={label} value={text} onInput={(event) => setText(event.currentTarget.value)} />
  );

  if (attention.kind === "gate") {
    return (
      <section class="attention">
        <h3>
          {item.id} · {attention.gate} at {attention.stage}
          {attention.commit && ` · ${attention.commit.slice(0, 7)}`}
        </h3>
        <pre>{attention.prompt}</pre>
        {attention.protectedPaths.length > 0 && (
          <p class="warning">Changes protected paths: {attention.protectedPaths.join(", ")}</p>
        )}
        {field("Note (optional)")}
        <div class="actions">
          {attention.answers.map((answer) => (
            <button
              key={answer}
              disabled={sending}
              onClick={() =>
                send({ type: "gate.answer", item: item.id, key: attention.key, answer, ...(text.trim() && { note: text }) })
              }
            >
              {answer}
            </button>
          ))}
        </div>
      </section>
    );
  }

  if (attention.kind === "prompt") {
    const press = (keys: string[]) =>
      send({ type: "prompt.answer", item: item.id, run: attention.run, key: attention.key, keys });
    return (
      <section class="attention">
        <h3>
          {attention.run} · {attention.promptKind}
        </h3>
        <pre class="screen">{attention.screen}</pre>
        <div class="actions">
          {promptKeys.map((key) => (
            <button key={key} disabled={sending} onClick={() => press([key])}>
              {key}
            </button>
          ))}
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const keys = text.split(/\s+/).filter(Boolean);
            const refused = keys.filter((key) => !PROMPT_KEYS.includes(key));
            setUnknown(refused);
            if (keys.length && !refused.length) void press(keys);
          }}
        >
          {field("Other keys, separated by spaces, then Enter")}
        </form>
        {unknown.length > 0 && (
          <p class="warning">
            Cannot send {unknown.join(", ")}. The keys are {PROMPT_KEYS.join(", ")}.
          </p>
        )}
      </section>
    );
  }

  return (
    <section class="attention">
      <h3>{item.id} · blocked</h3>
      <pre>{attention.reason}</pre>
      {field("Note for the retry (optional)")}
      <div class="actions">
        <button
          disabled={sending}
          onClick={() =>
            send({ type: "item.control", item: item.id, control: { type: "retry", ...(text.trim() && { note: text }) } })
          }
        >
          retry
        </button>
      </div>
    </section>
  );
}
