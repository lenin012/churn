export type Shortcut = "next" | "previous" | "write" | "answer" | "copy" | "leave";

export const shortcutHelp = "j/k move · / write · a answer · c copy attach · esc leave a field";

const shortcuts: Record<string, Shortcut> = { j: "next", k: "previous", "/": "write", a: "answer", c: "copy" };

/** No shortcut answers anything by itself: `a` only focuses, so a stray key cannot approve a merge. */
export function shortcut(press: {
  key: string;
  typing: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}): Shortcut | undefined {
  if (press.ctrlKey || press.metaKey || press.altKey) return undefined;
  if (press.key === "Escape") return "leave";
  return press.typing ? undefined : shortcuts[press.key];
}
