import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Kbd } from "@/components/ui/kbd";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { mentionToken, type MentionMenuModel, type MentionRow } from "./categories";
import { menuLabel, mentionRowId, type MentionMenuState } from "./use-mention-menu";

/** Stable, so only a moved highlight scrolls. Guarded: jsdom has no scrollIntoView. */
function scrollIntoView(node: HTMLButtonElement | null) {
  if (typeof node?.scrollIntoView === "function") node.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** The `@` and `@@` menu: category filters that stay put, then the sections. */
export function MentionMenu({ menu, id, activeId, tabKey, pick, setCategory }: Pick<MentionMenuState, "activeId" | "tabKey" | "pick" | "setCategory"> & { menu: MentionMenuModel; id: string }) {
  const configures = menu.trigger === "@@";
  return (
    <>
      <div className="flex shrink-0 border-b border-border/50">
        {configures ? (
          <span className="flex shrink-0 items-center pl-3 pr-1 text-xs font-medium">
            Configure<span className="max-sm:hidden">&nbsp;thread</span>
          </span>
        ) : null}
        <FilterStrip label={configures ? "Thread setting filters" : "Mention filters"}>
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
        </FilterStrip>
      </div>
      <div id={id} role="listbox" aria-label={menuLabel(menu)} className="flex min-h-0 flex-col gap-px overflow-y-auto p-1">
        {menu.sections.map(({ key, label, shortcut, rows, note }) => (
          <div key={key} role="group" aria-label={label} className="flex flex-col gap-px" {...{ [`data-${key}-suggestions`]: "" }}>
            {label ? (
              <div className="px-3 pb-0.5 pt-1 text-xs font-medium text-muted-foreground">
                {label}
                {shortcut ? <span className="ml-1.5 font-mono font-normal">{shortcut}</span> : null}
              </div>
            ) : null}
            {rows.length === 0 && note ? (
              <div className="flex h-8 items-center px-3 text-sm text-muted-foreground pointer-coarse:h-10">
                {note.searching ? <PendingRow text={note.text} /> : note.text}
              </div>
            ) : null}
            {rows.map((row) => {
              const rowId = mentionRowId(id, row);
              return <Row key={row.key} id={rowId} row={row} active={rowId === activeId} tab={row.key === tabKey} onPick={pick} />;
            })}
          </div>
        ))}
      </div>
    </>
  );
}

/** The filters in one line; an edge fades while more of them are past it. */
function FilterStrip({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const fade = () => {
    const node = ref.current;
    if (!node) return;
    const start = node.scrollLeft > 1 ? "transparent, black 1.5rem" : "black";
    const end = node.scrollWidth - node.clientWidth - node.scrollLeft > 1 ? "black calc(100% - 1.5rem), transparent" : "black";
    node.style.maskImage = start === end ? "" : `linear-gradient(to right, ${start}, ${end})`;
  };
  // Every render: the menu's width follows the composer's.
  useLayoutEffect(fade);
  return (
    <div ref={ref} role="group" aria-label={label} data-vaul-no-drag onScroll={fade} className="no-scrollbar flex min-w-0 scroll-px-7 gap-0.5 overflow-x-auto overscroll-x-contain p-1">
      {children}
    </div>
  );
}

/** A row on its way, in a row's shape. */
function PendingRow({ text }: { text: string }) {
  return (
    <>
      <Skeleton className="size-4 shrink-0" />
      <Skeleton className="ml-2 h-3.5 w-40" />
      <span className="sr-only">{text}</span>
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

function Row({ id, row, active, tab, onPick }: { id: string; row: MentionRow; active: boolean; tab: boolean; onPick: (row: MentionRow) => void }) {
  const button = (
    <button
      type="button"
      id={id}
      role="option"
      aria-selected={active}
      tabIndex={-1}
      ref={active ? scrollIntoView : undefined}
      className={cn(
        "flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-lg px-3 text-left text-sm transition-colors pointer-coarse:h-10",
        active ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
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
