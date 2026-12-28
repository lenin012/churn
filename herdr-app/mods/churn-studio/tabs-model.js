// Ported from Herdr Power Tools (https://github.com/stefanoginella/herdr-powertools), commit 95cf11b:
// packages/hide-names/mods/tabs-names/main.js (a tab's label, the gap a dragged tab lands in) and
// packages/hide-names/mods/pane-names/main.js (a pane's name and folder).
// Copyright 2026 Stefano Ginella, Apache License 2.0. Power Tools' files derive from Herdr (https://herdr.dev),
// also Apache License 2.0. Modified for Churn Studio.
//
// What the tab strip and a pane's header say. No Herdr imports: `node --test` runs this.

// Drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// Studio calls every shell "Shell".
const programName = (program) => (program?.shell ? "Shell" : program?.name);

// The pane a tab is named and marked after: its agent's, else its first.
export const leadPane = (panes, tab) =>
  panes.find((p) => p.tab === tab && p.program?.agent) ?? panes.find((p) => p.tab === tab);

// A tab Herdr named (unnamed, or after its program) follows its agent's live title, as the agents
// list does; a name the person gave stays.
export function tabLabel(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : programName(lead?.program) ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") &&
    live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

export function paneName(p) {
  // A program that sets no title leaves the terminal's address ("t16"): that isn't a name.
  const title = p.title && p.title !== p.terminal && !/^t\d+$/.test(p.title) ? p.title : null;
  return p.name || ((p.program?.agent || p.program?.shell) && programName(p.program)) || title ||
    p.program?.name || "terminal";
}

// The folder, with `~` for home; on another machine "ssh · folder", or the machine alone.
export function paneWhere(cwd, home, machine) {
  const folder = !cwd ? "" : cwd === home ? "~" : cwd.startsWith(`${home}/`) ? `~${cwd.slice(home.length)}` : cwd;
  if (!machine) return folder;
  return folder ? `ssh · ${folder}` : machine;
}

// The gap the pointer aims at over the tab at `i` (0: before the first), or null where the dragged
// tab, at `from`, would stay where it is.
export function dropGap(i, rightHalf, from) {
  const gap = i + (rightHalf ? 1 : 0);
  return from < 0 || gap === from || gap === from + 1 ? null : gap;
}

// `tab.move` counts from 1, and a gap after the tab still counts the tab itself.
export const moveTo = (gap, from) => (gap > from ? gap : gap + 1);
