import { useState } from "preact/hooks";

/** Enter sends, Shift+Enter starts a line. The text stays until the daemon accepts it. */
export function MessageBox(props: { placeholder: string; send: (text: string) => Promise<boolean> }) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const submit = async () => {
    if (!text.trim() || sending) return;
    setSending(true);
    if (await props.send(text)) setText("");
    setSending(false);
  };
  return (
    <textarea
      class="message"
      rows={2}
      aria-label={props.placeholder}
      placeholder={props.placeholder}
      value={text}
      onInput={(event) => setText(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
        event.preventDefault();
        void submit();
      }}
    />
  );
}
