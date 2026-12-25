import { shortcutHelp } from "../keys.ts";
import { heading, isClosed, sortedItems, type Selection, type View } from "../state.ts";

export function Sidebar(props: { view: View; selected: Selection; select: (selection: Selection) => void }) {
  const { view, selected, select } = props;
  const items = sortedItems(view);
  return (
    <nav>
      <ul>
        {Object.values(view.factories).map((factory) => (
          <li key={factory.id}>
            <button
              aria-current={!selected.item && selected.factory === factory.id}
              title={factory.path}
              onClick={() => select({ factory: factory.id })}
            >
              <span class="title">{factory.name}</span>
              <span class="meta">room{factory.applied ? "" : " · not applied"}</span>
            </button>
          </li>
        ))}
      </ul>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <button
              class={item.attention ? "needs" : isClosed(item) ? "closed" : ""}
              aria-current={selected.item === item.id}
              onClick={() => select({ factory: item.factory, item: item.id })}
            >
              <span class="title">
                {item.id} {item.title}
              </span>
              <span class="meta">
                {item.attention ? "needs you · " : ""}
                {item.status}
                {item.stage && ` · ${item.stage}`}
              </span>
              {!item.attention && !isClosed(item) && heading(view.directions[item.id]) && (
                <span class="meta">{heading(view.directions[item.id])}</span>
              )}
            </button>
          </li>
        ))}
      </ul>
      <p class="meta">{shortcutHelp}</p>
    </nav>
  );
}
