import { Spinner } from "@/components/custom/spinner";
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { mentionToken, type MentionMenuModel, type MentionRow } from "./categories";
import type { MentionMenuState } from "./use-mention-menu";

/** Stable, so only a moved highlight scrolls. Guarded: jsdom has no scrollIntoView. */
function scrollIntoView(node: HTMLButtonElement | null) {
  if (typeof node?.scrollIntoView === "function") node.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** The `@` and `@@` menu: category filters that stay put, then the sections. */
export function MentionMenu({ menu, activeKey, tabKey, pick, setCategory }: Pick<MentionMenuState, "activeKey" | "tabKey" | "pick" | "setCategory"> & { menu: MentionMenuModel }) {
  const configures = menu.trigger === "@@";
  return (
    <>
      <div role="group" aria-label={configures ? "Thread setting filters" : "Mention filters"} data-vaul-no-drag className="no-scrollbar flex shrink-0 gap-0.5 overflow-x-auto overscroll-x-contain border-b border-border/50 p-1">
        {configures ? <span className="flex shrink-0 items-center px-2 text-xs font-medium">Configure thread</span> : null}
        <Filter label="All" active={menu.category === null} onSelect={() => setCategory(null)} />
        {menu.filters.map((category) => (
          <Filter
            key={category.key}
            label={category.label}
            title={[mentionToken(menu.trigger, category, ""), ...(category.alias ? [`${menu.trigger}${category.alias}:`] : [])].join(" or ")}
            active={menu.category === category}
            onSelect={() => setCategory(category)}
          />
        ))}
      </div>
      <div className="flex min-h-0 flex-col gap-px overflow-y-auto p-1">
        {menu.sections.map(({ key, label, rows, note }) => (
          <div key={key} className="flex flex-col gap-px" {...{ [`data-${key}-suggestions`]: "" }}>
            <div className="px-3 pb-0.5 pt-1 text-xs font-medium text-muted-foreground">{label}</div>
            {rows.length === 0 && note ? (
              <div className="flex h-8 items-center px-3 text-sm text-muted-foreground">
                {note.searching ? <Spinner text={note.text} textPlacement="inline" /> : note.text}
              </div>
            ) : null}
            {rows.map((row) => (
              <Row key={row.key} row={row} active={row.key === activeKey} tab={row.key === tabKey} onPick={pick} />
            ))}
          </div>
        ))}
      </div>
    </>
  );
}

/** Not in the tab order: the editor keeps focus, and typing a prefix does the same from the keyboard. */
function Filter({ label, title, active, onSelect }: { label: string; title?: string; active: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-pressed={active}
      ref={active ? scrollIntoView : undefined}
      title={title}
      className={cn(
        "h-7 shrink-0 cursor-pointer rounded-md px-1.5 text-xs font-medium transition-colors pointer-coarse:h-9",
        active ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
      )}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onSelect}
    >
      {label}
    </button>
  );
}

function Row({ row, active, tab, onPick }: { row: MentionRow; active: boolean; tab: boolean; onPick: (row: MentionRow) => void }) {
  const button = (
    <button
      type="button"
      ref={active ? scrollIntoView : undefined}
      className={cn(
        "flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-lg px-3 text-left text-sm transition-colors",
        active ? "bg-muted/80 text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
      )}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onPick(row)}
    >
      {row.content}
      {tab ? <Kbd className="pointer-coarse:hidden">Tab</Kbd> : null}
    </button>
  );
  return row.wrap ? row.wrap(button) : button;
}
