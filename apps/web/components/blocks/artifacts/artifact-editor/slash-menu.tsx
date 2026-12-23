import { Fragment, useLayoutEffect, useRef } from "react";
import { shift, size } from "@floating-ui/react";
import { Extension, ReactRenderer } from "@tiptap/react";
import { Suggestion, SuggestionPluginKey, exitSuggestion, type SuggestionProps } from "@tiptap/suggestion";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { applySlashItem, slashItems, type SlashItem } from "./slash-commands";

type MenuProps = {
  id: string;
  items: SlashItem[];
  selected: number;
  highlight: (index: number) => void;
  choose: (item: SlashItem) => void;
  close: () => void;
};

function section(item?: SlashItem) {
  return item?.suggested ? "Suggested" : item?.group;
}

function Menu({ id, items, selected, highlight, choose, close }: MenuProps) {
  const list = useRef<HTMLDivElement>(null);
  const hovering = useRef(false);
  const active = useRef<HTMLButtonElement>(null);
  const emoji = items[0]?.group === "Emoji";
  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return;
    node.scrollTop = 0;
    const updateFade = () => {
      const remaining = node.scrollHeight - node.clientHeight - node.scrollTop;
      node.style.maskImage = remaining > 1 ? "linear-gradient(black calc(100% - 28px), transparent)" : "";
    };
    const observer = new ResizeObserver(updateFade);
    observer.observe(node);
    node.addEventListener("scroll", updateFade);
    updateFade();
    return () => {
      observer.disconnect();
      node.removeEventListener("scroll", updateFade);
    };
  }, [items]);
  useLayoutEffect(() => {
    if (!hovering.current) active.current?.scrollIntoView({ block: "nearest" });
    hovering.current = false;
  }, [selected, items]);

  return (
    <div
      data-vaul-no-drag
      className="bg-popover dark:bg-secondary text-popover-foreground flex max-h-[min(29.5rem,var(--menu-height,65dvh))] w-86 max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-xl border text-[15px] font-medium shadow-lg"
      onMouseDown={event => event.preventDefault()}
      onClick={event => event.stopPropagation()}
    >
      <div
        ref={list}
        id={id}
        role="listbox"
        aria-label="Artifact commands"
        className={cn(
          "scroll-py-7 overflow-y-auto overscroll-contain px-1 pb-2 [scrollbar-width:none]",
          emoji && "grid grid-cols-5"
        )}
      >
        {items.map((item, index) => (
          <Fragment key={`${section(item)}-${item.title}`}>
            {section(items[index - 1]) !== section(item) && (
              <div className={cn("text-muted-foreground col-span-full mx-2.5 flex h-9 items-center pt-1 text-[13px]", index > 0 && "mt-3 h-10 border-t")}>
                {section(item)}
              </div>
            )}
            <button
              id={`${id}-${index}`}
              type="button"
              role="option"
              tabIndex={-1}
              aria-label={item.title}
              aria-selected={selected === index}
              ref={selected === index ? active : undefined}
              className={cn(
                "flex h-[33.5px] cursor-pointer items-center gap-2.5 rounded-md px-2.5 aria-selected:bg-accent aria-selected:text-accent-foreground",
                emoji ? "justify-center text-lg" : "w-full"
              )}
              onPointerMove={event => {
                if (event.pointerType !== "mouse" || index === selected) return;
                hovering.current = true;
                highlight(index);
              }}
              onClick={() => choose(item)}
            >
              {!emoji && <item.icon className="size-[18px]" strokeWidth={1.6} />}
              {item.title}
              {item.hint && <span className="text-muted-foreground/75 ml-auto text-[13px]">{item.hint}</span>}
              {item.submenu && <ChevronRight className="text-muted-foreground ml-auto size-4" />}
            </button>
          </Fragment>
        ))}
        {!items.length && <div className="text-muted-foreground px-3 pt-3 pb-1 text-sm">No matching commands</div>}
      </div>
      <div className="border-t p-1">
        <button
          type="button"
          aria-label="Close menu"
          tabIndex={-1}
          className="hover:bg-accent flex h-8 w-full cursor-pointer items-center justify-between rounded-md px-2.5"
          onClick={close}
        >
          Close menu <span className="text-muted-foreground/75 text-[13px]">esc</span>
        </button>
      </div>
    </div>
  );
}

function renderMenu() {
  let renderer: ReactRenderer<unknown, MenuProps> | undefined;
  let unmount: (() => void) | undefined;
  let current: SuggestionProps;
  let items: SlashItem[];
  let selected = 0;

  function highlight(index: number) {
    selected = index;
    const dom = current.editor.view.dom;
    if (index >= 0 && items.length) dom.setAttribute("aria-activedescendant", `${renderer?.props.id}-${index}`);
    else dom.removeAttribute("aria-activedescendant");
    renderer?.updateProps({ selected, items });
  }

  function choose(item: SlashItem) {
    if (item.submenu) {
      items = item.submenu;
      highlight(0);
    } else {
      applySlashItem(current.editor, current.range, item);
    }
  }

  function update(props: SuggestionProps) {
    current = props;
    items = slashItems(props.editor, props.query);
    const dom = props.editor.view.dom;
    if (!renderer) {
      const id = `artifact-commands-${props.editor.instanceId}`;
      renderer = new ReactRenderer(Menu, {
        editor: props.editor, className: "pointer-events-auto z-[100]",
        props: { id, items, selected: -1, highlight, choose, close: () => exitSuggestion(props.editor.view) },
      });
      dom.setAttribute("aria-controls", id);
      unmount = props.mount(renderer.element);
    }
    highlight(props.query ? 0 : -1);
  }

  return {
    onBeforeStart: update,
    onBeforeUpdate: update,
    onKeyDown({ event }: { event: KeyboardEvent }) {
      if (event.isComposing || !renderer) return false;
      if (event.key === "Escape") event.stopPropagation();
      if (!items.length) return false;
      if (event.key === "Enter") choose(items[Math.max(0, selected)]);
      else if (event.key === "ArrowDown") highlight((selected + 1) % items.length);
      else if (event.key === "ArrowUp") highlight(selected <= 0 ? items.length - 1 : selected - 1);
      else return false;
      event.stopPropagation();
      return true;
    },
    onExit() {
      if (!renderer) return;
      const dom = current.editor.view.dom;
      dom.removeAttribute("aria-controls");
      dom.removeAttribute("aria-activedescendant");
      unmount?.();
      renderer.destroy();
      renderer = undefined;
    },
  };
}

export const ArtifactSlashMenu = Extension.create({
  name: "artifactSlashMenu",
  priority: 1100,
  onBlur() {
    if (SuggestionPluginKey.getState(this.editor.state)?.active) exitSuggestion(this.editor.view);
  },
  addProseMirrorPlugins() {
    return [Suggestion({
      editor: this.editor,
      char: "/",
      allowedPrefixes: null,
      allow: ({ state, range }) => {
        const pos = state.doc.resolve(range.from);
        return !pos.parent.type.spec.code && !state.doc.rangeHasMark(range.from, range.to, state.schema.marks.code)
          && (!pos.parentOffset || pos.nodeBefore?.type.name === "hardBreak" || /\s$/.test(pos.nodeBefore?.text ?? ""));
      },
      shouldShow: ({ editor, transaction }) => editor.view.hasFocus() && transaction.getMeta("addToHistory") !== false
        && (transaction.docChanged || SuggestionPluginKey.getState(editor.state)?.active),
      floatingUi: {
        strategy: "fixed",
        middleware: [
          shift({ padding: 8 }),
          size({ padding: 8, apply: ({ elements, availableHeight }) => {
            elements.floating.style.setProperty("--menu-height", `${availableHeight}px`);
          } }),
        ],
      },
      render: renderMenu,
    })];
  },
});
