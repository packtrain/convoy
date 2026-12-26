"use client";

import { useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronDown,
  Ellipsis,
  LockKeyhole,
  PanelRightOpen,
  Pin,
  PinOff,
  Plus,
  Settings2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownSearchInput } from "@/components/custom/dropdown-search-input";
import { ThreadCollapsibleSection } from "@/components/blocks/thread/thread-list-sections";
import { SheetMenu, SheetMenuItem } from "@/components/blocks/mobile/mobile-sheet-menu";
import { useElementWidth } from "@/hooks/browser/use-element-width";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import { ProjectSidebar } from "../single-project-sidebar/project-sidebar";
import { type Assistant, type Workspace, convoy, latest } from "./assistant";
import { AssistantAvatar } from "./assistant-avatar";
import { Conversation } from "./conversation";
import { AssistantDetails, AssistantEditor } from "./assistant-details";

export default function AssistantsPlaygroundPage() {
  const [projects, setProjects] = useState<Record<string, Workspace>>({ os: convoy });
  return (
    <ProjectSidebar
      assistants={(project) => (
        <AssistantHome
          key={project.id}
          project={project.name}
          workspace={projects[project.id] ?? { selected: 0, assistants: [] }}
          onChange={(workspace) => setProjects({ ...projects, [project.id]: workspace })}
        />
      )}
    />
  );
}

function AssistantHome({
  project,
  workspace,
  onChange,
}: {
  project: string;
  workspace: Workspace;
  onChange: (workspace: Workspace) => void;
}) {
  const [showChat, setShowChat] = useState(false);
  const [creating, setCreating] = useState(false);
  const [tab, setTab] = useState("tasks");
  const [menu, setMenu] = useState(false);
  const [layout, setLayout] = useState<"Rows" | "Cards">("Rows");
  const cards = layout === "Cards";
  const [query, setQuery] = useState("");
  const container = useRef<HTMLDivElement>(null);
  const wide = (useElementWidth(container) ?? 0) >= 880;
  const [docked, setDocked] = useState(true);
  const [overlay, setOverlay] = useState(false);
  const visible = wide ? docked : overlay;
  const setVisible = wide ? setDocked : setOverlay;
  const { selected, assistants } = workspace;
  const assistant = assistants[selected];

  function openSettings() {
    setMenu(false);
    setTab("settings");
    setVisible(true);
  }

  function update(patch: Partial<Assistant>, index = selected) {
    const items = assistants.map((item, i) => (i === index ? { ...item, ...patch } : item));
    if (
      patch.messages ||
      (patch.review?.decision !== undefined && patch.review.decision !== assistants[index].review?.decision)
    ) {
      items.unshift(...items.splice(index, 1));
      onChange({ selected: 0, assistants: items });
    } else onChange({ selected: index, assistants: items });
  }

  const matches = assistants.filter((item) =>
    [item.name, latest(item).text].some((text) => text.toLowerCase().includes(query.trim().toLowerCase()))
  );
  const groups = [
    { label: "Pinned", items: matches.filter((item) => item.pinned), shortcuts: true },
    { label: "Unpinned", items: matches.filter((item) => !item.pinned), shortcuts: false },
  ];

  function row(item: Assistant, shortcut = false) {
    const last = latest(item);
    const active = item === assistant;
    return (
      <button
        key={item.id}
        type="button"
        aria-current={active ? "true" : undefined}
        onClick={() => {
          update({ unread: false }, assistants.indexOf(item));
          setShowChat(true);
        }}
        className={cn(
          "group relative flex min-w-0 cursor-pointer items-center text-left hover:bg-muted/70",
          shortcut
            ? "w-24 shrink-0 flex-col gap-1 rounded-xl py-3"
            : cards
              ? "w-full gap-3 rounded-xl px-3 py-3 @max-2xl:bg-muted/60 @2xl:px-2.5"
              : "w-full gap-3 px-3 py-3.5 @2xl:gap-2.5",
          active &&
            (cards ? "@2xl:bg-sidebar-accent @2xl:hover:bg-sidebar-accent" : "@2xl:bg-accent @2xl:hover:bg-accent")
        )}
      >
        <span className="relative shrink-0">
          <AssistantAvatar
            portrait={item.portrait}
            tint={item.tint}
            className={shortcut ? "size-16" : cards ? "size-12 @2xl:size-10" : "size-11 @2xl:size-8"}
          />
          {item.unread && (
            <span className="absolute -right-0.5 top-0 size-2.5 rounded-full bg-info ring-2 ring-background">
              <span className="sr-only">Unread</span>
            </span>
          )}
        </span>
        <span className={cn("min-w-0", shortcut ? "w-full text-center" : "flex-1")}>
          <span className={cn("flex items-center gap-1.5", shortcut && "justify-center")}>
            <span
              className={cn(
                "truncate font-medium",
                shortcut ? "text-sm" : "text-base @2xl:text-sm",
                item.unread && "font-semibold"
              )}
            >
              {item.name}
            </span>
            {!shortcut && (
              <span className="ml-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                {last.time}
              </span>
            )}
          </span>
          {!shortcut && (
            <span
              className={cn(
                "block truncate text-sm text-muted-foreground @2xl:text-[13px]",
                cards && "mt-0.5",
                item.unread && "text-foreground/85"
              )}
            >
              {(item.draft || !!item.attachments?.length) && <span className="text-warning">Draft · </span>}
              {item.draft || item.attachments?.[0]?.name || last.text}
            </span>
          )}
        </span>
      </button>
    );
  }

  function rows(items: Assistant[], shortcuts = false) {
    return (
      <div className={cn(shortcuts && "hidden @2xl:block", cards && "space-y-1 px-2 py-1.5")}>
        {items.map((item) => row(item))}
      </div>
    );
  }

  return (
    <div className="@container flex h-dvh overflow-hidden text-sm">
      <nav
        aria-label="Assistants"
        className={cn(
          "min-w-0 flex-col @2xl:w-68 @2xl:shrink-0 @2xl:border-r @4xl:w-80",
          showChat ? "hidden @2xl:flex" : "flex w-full"
        )}
      >
        <header className="flex h-14 shrink-0 items-center gap-2 border-b px-3">
          <SidebarTrigger className="md:hidden" />
          <h1 className="text-base font-medium @2xl:text-sm">Assistants</h1>
          <div role="group" aria-label="Assistant list layout" className="ml-auto flex items-center gap-0.5">
            {(["Rows", "Cards"] as const).map((style) => (
              <Button
                key={style}
                size="xs"
                variant={style === layout ? "secondary" : "ghost"}
                className="px-2 text-muted-foreground aria-pressed:text-foreground @max-2xl:h-8"
                aria-pressed={style === layout}
                onClick={() => setLayout(style)}
              >
                {style}
              </Button>
            ))}
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="New assistant"
            title="New assistant"
            className="@max-2xl:min-h-10 @max-2xl:min-w-10"
            onClick={() => setCreating(true)}
          >
            <Plus />
          </Button>
        </header>
        <div className="flex h-[41px] shrink-0 items-center border-b px-1">
          <DropdownSearchInput
            wrapperClassName="w-full p-0"
            placeholder="Search assistants…"
            aria-label="Search assistants"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            showClearButton={!!query}
            onClear={() => setQuery("")}
            onKeyDown={(event) => {
              if (event.key === "Escape") setQuery("");
            }}
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto pb-3">
          {query.trim()
            ? rows(matches)
            : groups.map(
                ({ label, items, shortcuts }) =>
                  items.length > 0 && (
                    <ThreadCollapsibleSection
                      key={label}
                      label={label}
                      storageKey={"playground.assistants." + label}
                      compactLayout
                    >
                      {shortcuts && (
                        <div className="flex justify-center-safe gap-3 overflow-x-auto py-2 @2xl:hidden">
                          {items.map((item) => row(item, true))}
                        </div>
                      )}
                      {rows(items, shortcuts)}
                    </ThreadCollapsibleSection>
                  )
              )}
          {!matches.length && assistants.length > 0 && (
            <p className="p-5 text-center text-muted-foreground">No matching assistants</p>
          )}
          {!assistants.length && (
            <button
              className="flex w-full cursor-pointer items-center justify-between rounded-lg bg-muted p-3"
              onClick={() => setCreating(true)}
            >
              Create your first assistant <ArrowUpRight className="size-4" />
            </button>
          )}
        </div>
      </nav>
      {assistant ? (
        <div ref={container} className={cn("min-w-0 flex-1", showChat ? "flex" : "hidden @2xl:flex")}>
          <div className="flex min-w-0 flex-1 flex-col">
            <header className="flex h-14 shrink-0 items-center gap-2 border-b px-3 @2xl:px-4">
              <Button
                size="icon"
                variant="ghost"
                className="@2xl:hidden"
                aria-label="Back to assistants"
                onClick={() => setShowChat(false)}
              >
                <ArrowLeft />
              </Button>
              <button
                className="mx-auto flex min-w-0 cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 font-medium hover:bg-muted @2xl:mx-0"
                onClick={() => openSettings()}
              >
                <AssistantAvatar
                  portrait={assistant.portrait}
                  tint={assistant.tint}
                  className="size-7 @2xl:size-6"
                />
                <span className="truncate">{assistant.name}</span>
                <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
              </button>
              <span className="ml-auto hidden items-center gap-1.5 text-xs text-muted-foreground @2xl:flex">
                <LockKeyhole className="size-3" />
                Private
              </span>
              <SheetMenu
                open={menu}
                onOpenChange={setMenu}
                title="Conversation options"
                description="Edit or pin this assistant."
                align="end"
                contentClassName="w-52"
                trigger={
                  <Button variant="ghost" size="icon-sm" aria-label="Conversation options">
                    <Ellipsis />
                  </Button>
                }
              >
                <SheetMenuItem onClick={openSettings}>
                  <Settings2 />
                  Assistant settings
                </SheetMenuItem>
                <SheetMenuItem
                  onClick={() => {
                    setMenu(false);
                    update({ pinned: !assistant.pinned });
                  }}
                >
                  {assistant.pinned ? (
                    <>
                      <PinOff /> Unpin
                    </>
                  ) : (
                    <>
                      <Pin /> Pin
                    </>
                  )}
                </SheetMenuItem>
              </SheetMenu>{" "}
              {!visible && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Open assistant sidebar"
                  title="Tasks and settings"
                  onClick={() => {
                    setTab("tasks");
                    setVisible(true);
                  }}
                >
                  <PanelRightOpen />
                </Button>
              )}
            </header>
            <Conversation key={assistant.id} assistant={assistant} update={update} />
          </div>
          <AssistantDetails
            key={assistant.id + "-details"}
            assistants={assistants}
            tab={tab}
            onTab={setTab}
            assistant={assistant}
            update={update}
            container={container}
            wide={wide}
            open={visible}
            onClose={() => setVisible(false)}
          />
        </div>
      ) : (
        <div className="hidden flex-1 place-items-center @2xl:grid">
          <Button variant="secondary" onClick={() => setCreating(true)}>
            <Plus />
            New assistant in {project}
          </Button>
        </div>
      )}
      {creating && (
        <AssistantEditor
          project={project}
          assistants={assistants}
          onClose={() => setCreating(false)}
          onSave={(item) => {
            onChange({ selected: 0, assistants: [item, ...assistants] });
            setCreating(false);
            setTab("tasks");
            setQuery("");
            setShowChat(true);
          }}
        />
      )}
    </div>
  );
}
