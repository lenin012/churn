import type { CheckRecord, Direction, JournalEvent, WorkItem } from "@sf/contracts";
import { useEffect, useState } from "preact/hooks";
import { getText, itemPath } from "../api.ts";
import { clock, describe } from "../timeline.ts";

export function Detail(props: {
  item: WorkItem;
  events: JournalEvent[];
  direction: Direction | undefined;
  attach: string | undefined;
  load?: (path: string) => Promise<string>;
}) {
  const { item, events, direction, attach, load = getText } = props;
  return (
    <aside>
      {attach && <Attach command={attach} />}
      {direction && <Heading direction={direction} />}
      <section>
        <h3>Checks</h3>
        {item.checks.length === 0 && <p class="meta">none yet</p>}
        {item.checks.toReversed().map((check) => (
          <Check key={check.id} item={item.id} check={check} load={load} />
        ))}
      </section>
      <section>
        <h3>Diff</h3>
        <Fetched
          key={`${item.id} ${item.head}`}
          summary={item.head ? `${item.base.slice(0, 7)}..${item.head.slice(0, 7)}` : "changes"}
          path={`${itemPath(item.id)}/diff`}
          load={load}
          diff
        />
      </section>
      <section>
        <h3>Timeline</h3>
        <ol>
          {events.map((event) => (
            <li key={event.key}>
              <span class="meta" title={event.at}>
                {clock(event.at)}
              </span>
              <pre>{describe(event)}</pre>
            </li>
          ))}
        </ol>
      </section>
    </aside>
  );
}

function Attach(props: { command: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => setCopied(false), [props.command]);
  return (
    <section class="attach">
      <code>{props.command}</code>
      <button id="copy" onClick={() => navigator.clipboard.writeText(props.command).then(() => setCopied(true))}>
        {copied ? "copied" : "copy"}
      </button>
    </section>
  );
}

function Heading(props: { direction: Direction }) {
  const { todos, lastMessage, recentTools, denied } = props.direction;
  const mark = { pending: "○", in_progress: "▶", completed: "✓" };
  return (
    <section>
      <h3>Direction</h3>
      <ul>
        {todos.map((todo, index) => (
          <li key={index} class={todo.status}>
            {mark[todo.status]} {todo.text}
          </li>
        ))}
      </ul>
      {lastMessage && <pre>{lastMessage}</pre>}
      {denied.map((refusal, index) => (
        <p key={index} class="warning">
          denied {refusal.tool}: {refusal.input}
        </p>
      ))}
      <ul class="tools">
        {recentTools.map((tool, index) => (
          <li key={index}>
            <span class="meta">{clock(tool.at)}</span> {tool.name} {tool.summary}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Check(props: { item: string; check: CheckRecord; load: (path: string) => Promise<string> }) {
  const { item, check } = props;
  const [, , round, name] = check.id.split("/");
  return (
    <Fetched
      key={check.status}
      summary={`${check.check} ${check.status}${check.required ? "" : " (optional)"} · round ${round} · ${check.commit.slice(0, 7)}`}
      tone={check.status}
      path={`${itemPath(item)}/checks/${round}/${encodeURIComponent(name!)}`}
      load={props.load}
    />
  );
}

/** Text that is fetched when its summary is opened, and again on the next opening. */
function Fetched(props: {
  summary: string;
  tone?: string;
  path: string;
  load: (path: string) => Promise<string>;
  diff?: boolean;
}) {
  const [text, setText] = useState<string>();
  return (
    <details
      onToggle={(event) => {
        if (event.currentTarget.open) props.load(props.path).then(setText, (error: Error) => setText(error.message));
      }}
    >
      <summary class={props.tone}>{props.summary}</summary>
      <pre>{text === undefined ? "loading" : text === "" ? "empty" : props.diff ? <DiffLines text={text} /> : text}</pre>
    </details>
  );
}

function DiffLines(props: { text: string }) {
  const tone = (line: string) => (line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : "");
  return (
    <>
      {props.text.split("\n").map((line, index) => (
        <span key={index} class={tone(line)}>
          {line + "\n"}
        </span>
      ))}
    </>
  );
}
