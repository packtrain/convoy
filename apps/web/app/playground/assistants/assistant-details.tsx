import { useState, type RefObject } from "react";
import {
  Check,
  Circle,
  CircleCheck,
  ListChecks,
  LockKeyhole,
  Pause,
  Pin,
  Play,
  Repeat2,
  Search,
  Settings2,
  Brain,
  ScrollText,
  Pencil,
  Maximize2,
  Minimize2,
} from "lucide-react";
import { ThreadDetailSidebarShell } from "@/components/blocks/thread/thread-detail-sidebar-shell";
import { ThreadSidebarTabBar } from "@/components/blocks/thread/thread-sidebar-tabs";
import { AddTaskRow } from "@/components/blocks/tasks/add-task-row";
import { MobileSheet } from "@/components/blocks/mobile/mobile-sheet";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTitleBar, DialogDescription } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { Tabs, TabsList, TabsContent, TabsTrigger } from "@/components/ui/tabs";
import {
  PromptContentEditor,
  FileNote,
  boundedPromptEditorClassName,
} from "@/components/blocks/settings-catalog/settings-prompt-editor";
import { useResizePanel } from "@/hooks/ui/use-resize-panel";
import { useIsMobile } from "@/hooks/browser/use-mobile";
import { cn } from "@/lib/utils";
import { models, type Assistant } from "./assistant";
import { AssistantAvatar, collections, isPixel, palette, type Tint } from "./assistant-avatar";
import styles from "./settings.module.css";
import { Defaults } from "./model-select";

const bounds = { min: 360, max: 800, maxFraction: 0.5, default: 418, storageKey: "playground.assistant.sidebar" };
const tabs = [
  { id: "tasks", label: "Tasks", icon: <ListChecks className="size-4" /> },
  { id: "settings", label: "Settings", icon: <Settings2 className="size-4" /> },
];
type Props = { assistant: Assistant; update: (patch: Partial<Assistant>) => void };
type Appearance = Pick<Assistant, "portrait" | "tint" | "pinned">;

function Characters({ portrait, tint, onChange }: Appearance & { onChange: (value: Appearance) => void }) {
  const groups = Object.entries(collections);
  return (
    <Tabs className="gap-0" defaultValue={groups.find(([, list]) => list.some((item) => item === portrait))?.[0]}>
      <TabsList variant="underline" className="px-1">
        {groups.map(([key]) => (
          <TabsTrigger className="flex-1 cursor-pointer text-[13px]" key={key} value={key}>
            {key}
          </TabsTrigger>
        ))}
      </TabsList>
      {groups.map(([label, list]) => (
        <TabsContent key={label} value={label} className="py-4">
          <div className="grid grid-cols-4 justify-items-center gap-y-3 px-3">
            {list.map((value) => (
              <button
                type="button"
                key={value}
                aria-label={value}
                title={value}
                aria-pressed={value === portrait}
                onClick={() => onChange({ portrait: value, tint })}
                className="relative grid size-11 cursor-pointer place-items-center rounded-full hover:bg-muted aria-pressed:ring-2 aria-pressed:ring-foreground"
              >
                <AssistantAvatar portrait={value} tint={tint} className={isPixel(value) ? "size-8" : "size-9"} />
                {portrait === value && (
                  <span className="absolute right-0 bottom-0 grid size-3.5 place-items-center rounded-full bg-foreground text-background">
                    <Check className="size-2.5 stroke-3" />
                  </span>
                )}
              </button>
            ))}
          </div>
          {label !== "Portraits" && (
            <div
              role="group"
              aria-label="Character color"
              className="mt-4 flex items-center justify-center gap-1.5 border-t pt-3"
            >
              {[undefined, ...(Object.keys(palette) as Tint[])].map((color) => (
                <button
                  key={color ?? "auto"}
                  aria-label={color ?? "Original colors"}
                  title={color ?? "Original colors"}
                  type="button"
                  aria-pressed={color === tint}
                  className="grid size-6 cursor-pointer place-items-center rounded-full aria-pressed:ring-1 aria-pressed:ring-foreground"
                  onClick={() =>
                    onChange({
                      portrait: isPixel(portrait) && list.some((value) => value === portrait) ? portrait : list[0],
                      tint: color,
                    })
                  }
                >
                  <span
                    className="size-4 rounded-full"
                    style={{
                      background: color
                        ? palette[color][0]
                        : "conic-gradient(#b295ff,#6bb5ff,#55dab0,#ffca56,#ff876e,#b295ff)",
                    }}
                  />
                </button>
              ))}
            </div>
          )}
        </TabsContent>
      ))}
    </Tabs>
  );
}

function AvatarPicker({ portrait, tint, onChange }: Appearance & { onChange: (appearance: Appearance) => void }) {
  const mobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const trigger = (
    <button
      type="button"
      aria-label="Change avatar"
      title="Change avatar"
      className="group relative grid size-10 shrink-0 cursor-pointer place-items-center rounded-lg hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
      onClick={mobile ? () => setOpen(true) : undefined}
    >
      <AssistantAvatar portrait={portrait} tint={tint} className="size-9" />
      <span className="absolute -right-0.5 -bottom-0.5 grid size-4 place-items-center rounded-full border bg-background text-muted-foreground group-hover:text-foreground">
        <Pencil className="size-2.5" />
      </span>
    </button>
  );
  const picker = <Characters portrait={portrait} tint={tint} onChange={onChange} />;
  if (mobile)
    return (
      <>
        {trigger}
        <MobileSheet
          nested
          open={open}
          title="Change avatar"
          description="Choose a character and color."
          onClose={() => setOpen(false)}
          body="fill"
        >
          <div className="flex items-center justify-between px-4 pt-3 pb-2">
            <h2 className="font-medium">Change avatar</h2>
            <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
              Done
            </Button>
          </div>
          {picker}
        </MobileSheet>
      </>
    );
  return (
    <Popover>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={8}
        collisionPadding={12}
        aria-label="Choose an avatar"
        className="w-80 p-0"
      >
        {picker}
      </PopoverContent>
    </Popover>
  );
}

function IdentityRow({
  identity,
  onChange,
  name,
  setName,
  taken,
  onCommit,
}: {
  identity: Appearance;
  onChange: (value: Appearance) => void;
  name: string;
  setName: (name: string) => void;
  taken: boolean;
  onCommit?: () => void;
}) {
  const { portrait, tint, pinned } = identity;
  const label = pinned ? "Unpin assistant" : "Pin assistant";
  return (
    <div className="flex items-center gap-3 px-4 py-4">
      <AvatarPicker portrait={portrait} tint={tint} onChange={onChange} />
      <label className="min-w-0 flex-1">
        <span className="sr-only">Assistant name</span>
        <Input
          aria-invalid={taken}
          placeholder="Assistant name"
          value={name}
          maxLength={32}
          onChange={(e) => setName(e.target.value)}
          onBlur={onCommit}
          onKeyDown={(e) => {
            if (onCommit && e.key === "Enter") e.currentTarget.blur();
          }}
        />
        {taken && <span className="text-xs text-destructive">This name is already in use.</span>}
      </label>
      <Button
        variant="ghost"
        type="button"
        size="icon-sm"
        title={label}
        aria-label={label}
        aria-pressed={!!pinned}
        className={cn("shrink-0 text-muted-foreground", pinned && "text-foreground")}
        onClick={() => onChange({ portrait, tint, pinned: !pinned })}
      >
        <Pin className={cn(pinned && "fill-current")} />
      </Button>
    </div>
  );
}

export function AssistantEditor({
  project,
  assistants,
  onClose,
  onSave,
}: {
  project: string;
  assistants: Assistant[];
  onClose: () => void;
  onSave: (assistant: Assistant) => void;
}) {
  const mobile = useIsMobile();
  const [name, setName] = useState("");
  const [identity, setIdentity] = useState<Appearance>({ portrait: "Inky" });
  const [profile, setProfile] = useState("MacBook Pro");
  const [run, setRun] = useState<Pick<Assistant, "model" | "effort">>({ model: models[0] });
  const taken = assistants.some((a) => a.name.toLowerCase() === name.trim().toLowerCase());
  const form = (
    <form
      className="flex min-h-0 flex-col text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim() && !taken)
          onSave({
            id: "new-" + assistants.length,
            name: name.trim(),
            ...identity,
            profile,
            ...run,
            draft: "",
            messages: [],
            memory: "",
          });
      }}
    >
      <div className="min-h-0 overflow-y-auto overscroll-contain">
        <IdentityRow
          identity={identity}
          name={name}
          setName={setName}
          taken={taken}
          onChange={(patch) => setIdentity({ ...identity, ...patch })}
        />
        <div className="border-t px-4 py-3">
          <Defaults
            profile={profile}
            onProfile={setProfile}
            {...run}
            onChange={(model, effort) => setRun({ model, effort })}
          />
          <p className="mt-2 flex items-start gap-2 text-xs leading-5 text-muted-foreground">
            <LockKeyhole className="mt-0.5 size-3.5 shrink-0" />
            You can’t change the profile later. The first message locks the provider.
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-end gap-2 border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <span className="mr-auto truncate text-xs text-muted-foreground max-[360px]:hidden">
          Private in {project}
        </span>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={!name.trim() || taken}>Create assistant</Button>
      </div>
    </form>
  );
  return mobile ? (
    <MobileSheet
      open
      title="New assistant"
      description="Create a private assistant."
      body="fill"
      onClose={onClose}
    >
      <h2 className="shrink-0 pt-4 pb-2 text-center text-base font-semibold">New assistant</h2>
      {form}
    </MobileSheet>
  ) : (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="flex max-h-[92dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[480px]">
        <DialogTitleBar>
          <DialogTitle>New assistant</DialogTitle>
        </DialogTitleBar>
        <DialogDescription className="sr-only">Create a private assistant in {project}.</DialogDescription>
        {form}
      </DialogContent>
    </Dialog>
  );
}

const files = [
  {
    id: "job",
    label: "Prompt",
    path: "AGENTS.md",
    icon: ScrollText,
    note: "Instructions for the assistant. Changes apply to the next message.",
    placeholder: "What should this assistant take care of?",
  },
  {
    id: "memory",
    label: "Memory",
    path: "MEMORY.md",
    icon: Brain,
    note: "What this assistant remembers between messages. You can also ask it to remember something in chat.",
    placeholder: "Add preferences or facts to remember…",
  },
] as const;

function Settings({ assistant, assistants, update }: Props & { assistants: Assistant[] }) {
  const [name, setName] = useState(assistant.name);
  const [activeFile, setActiveFile] = useState<string>(files[0].id);
  const file = files.find((item) => item.id === activeFile) ?? files[0];
  const mobile = useIsMobile();
  const [expanded, setExpanded] = useState(false);
  const focused = mobile && expanded;
  const editor = (
    <PromptContentEditor
      ariaLabel={file.label}
      value={assistant[file.id] ?? ""}
      onChange={(value) => update({ [file.id]: value })}
      placeholder={file.placeholder}
      className="min-h-0 flex-1 rounded-none border-0"
      editorClassName={boundedPromptEditorClassName}
    />
  );
  const expandLabel = focused ? "Show settings" : "Expand " + file.label.toLowerCase();
  const taken = assistants.some((a) => a !== assistant && a.name.toLowerCase() === name.trim().toLowerCase());
  const { model, effort, profile } = assistant;
  return (
    <div className="flex min-h-full flex-col divide-y text-sm">
      {!focused && (
        <>
          <IdentityRow
            identity={assistant}
            onChange={update}
            name={name}
            setName={setName}
            taken={taken}
            onCommit={() => {
              const next = name.trim();
              if (!next || taken) {
                setName(assistant.name);
                return;
              }
              setName(next);
              if (next !== assistant.name) update({ name: next });
            }}
          />
          <section className="px-4 py-3">
            <Defaults
              profile={profile}
              model={model}
              effort={effort}
              provider={assistant.messages[0]?.model.cli}
              onChange={(model, effort) => update({ model, effort, nextModel: undefined, nextEffort: undefined })}
            />
          </section>
        </>
      )}
      <Tabs
        value={activeFile}
        onValueChange={setActiveFile}
        className="@container flex-1 gap-3 px-4 pt-2 pb-4 max-[360px]:px-2"
      >
        <div className="flex items-center justify-between gap-2 border-b">
          <TabsList aria-label="Assistant files" variant="underline" className="w-fit border-0">
            {files.map((item) => (
              <TabsTrigger key={item.id} value={item.id}>
                <item.icon />
                {item.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <div className="flex items-center gap-1">
            <span className="hidden font-mono text-[11px] text-muted-foreground @xs:inline">{file.path}</span>
            <FileNote note={file.note} />
          </div>
        </div>
        <TabsContent
          key={file.id}
          value={file.id}
          className={cn("relative flex h-64 flex-auto flex-col overflow-hidden rounded-lg border", styles.editor)}
        >
          {expanded && !mobile ? (
            <Dialog open onOpenChange={setExpanded}>
              <DialogContent className="flex h-[90dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(1200px,calc(100vw-2rem))]">
                <DialogTitleBar className="h-11 pb-3">
                  <DialogTitle className="truncate">{assistant.name} · {file.label}</DialogTitle>
                </DialogTitleBar>
                <DialogDescription className="sr-only">{file.note}</DialogDescription>
                <div className="flex min-h-0 flex-1 border-t">{editor}</div>
              </DialogContent>
            </Dialog>
          ) : (
            editor
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="absolute top-1.5 right-1 z-20 text-muted-foreground"
            aria-label={expandLabel}
            title={expandLabel}
            onClick={() => setExpanded(!expanded)}
          >
            {focused ? <Minimize2 /> : <Maximize2 />}
          </Button>
        </TabsContent>
      </Tabs>
    </div>
  );
}

export function AssistantDetails({
  assistant,
  assistants,
  update,
  container,
  wide,
  open,
  onClose,
  tab,
  onTab,
}: Props & {
  assistants: Assistant[];
  container: RefObject<HTMLDivElement | null>;
  wide: boolean;
  open: boolean;
  onClose: () => void;
  tab: string;
  onTab: (id: string) => void;
}) {
  const { width, handleMouseDown, adjustWidthBy } = useResizePanel(container, { bounds });
  const header = <ThreadSidebarTabBar tabs={tabs} activeId={tab} onSelect={onTab} onCloseSidebar={onClose} />;
  const body =
    tab === "tasks" ? (
      <Tasks assistant={assistant} update={update} />
    ) : (
      <Settings assistant={assistant} assistants={assistants} update={update} />
    );
  const mobile = useIsMobile();
  if (!wide && !mobile)
    return (
      <Sheet
        open={open}
        onOpenChange={(value) => {
          if (!value) onClose();
        }}
      >
        <SheetContent showCloseButton={false} className="gap-0 data-[side=right]:sm:max-w-md">
          <SheetTitle className="sr-only">Tasks and settings</SheetTitle>
          {header}
          <div className="min-h-0 flex-1 overflow-auto">{body}</div>
        </SheetContent>
      </Sheet>
    );
  return (
    <ThreadDetailSidebarShell
      isOpen={open}
      title="Assistant sidebar"
      width={width}
      onClose={onClose}
      bounds={bounds}
      onResizeMouseDown={handleMouseDown}
      onResizeByStep={adjustWidthBy}
      header={header}
    >
      {body}
    </ThreadDetailSidebarShell>
  );
}

function Tasks({ assistant: { tasks = [], review }, update }: Props) {
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");
  const [openOnly, setOpenOnly] = useState(false);
  const search = query.trim().toLowerCase();
  const rows = tasks
    .map((task, index) => ({ ...task, index }))
    .filter((t) => (!openOnly || !t.done) && t.title.toLowerCase().includes(search));
  const recurring = review && "draft daily release notes".includes(search);
  return (
    <>
      <div className="flex h-11 items-center gap-1 border-b bg-muted/25 pr-3 pl-4">
        <Search className="size-4 shrink-0 text-muted-foreground" />
        <input
          className="mx-1 min-w-0 flex-1 text-sm outline-none placeholder:text-muted-foreground"
          placeholder="Search tasks"
          aria-label="Search tasks"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {["Open", "All"].map((label) => (
          <Button
            key={label}
            size="xs"
            shape="pill"
            variant={(label === "Open") === openOnly ? "secondary" : "ghost"}
            aria-pressed={(label === "Open") === openOnly}
            onClick={() => setOpenOnly(label === "Open")}
          >
            {label}
          </Button>
        ))}
      </div>
      {rows.map(({ title, index, done }) => (
        <button
          key={index}
          className="flex min-h-11 w-full cursor-pointer items-center gap-3 border-b px-4 py-2 text-left text-sm hover:bg-muted/50"
          aria-pressed={done}
          onClick={() =>
            update({ tasks: tasks.map((task, i) => (i === index ? { ...task, done: !done } : task)) })
          }
        >
          {done ? (
            <CircleCheck className="size-4 shrink-0 text-success" />
          ) : (
            <Circle className="size-4 shrink-0 fill-muted text-muted-foreground/60" />
          )}
          <span className={cn("flex-1 wrap-anywhere", done && "text-muted-foreground line-through")}>{title}</span>
        </button>
      ))}
      {!search && (
        <AddTaskRow
          contentInset={16}
          value={draft}
          onChange={setDraft}
          onCancel={() => setDraft("")}
          onCommit={(title) => {
            if (title) update({ tasks: [...tasks, { title, done: false }] });
            setDraft("");
          }}
        />
      )}
      {recurring && (
        <section>
          <h3 className="flex h-9 items-center gap-2 border-b bg-muted/25 px-4 text-xs font-medium text-muted-foreground">
            <Repeat2 className="size-3.5" />
            Recurring
          </h3>
          <div className="flex items-center gap-3 border-b px-4 py-3 text-sm">
            <div>
              Draft release notes
              <p className="mt-0.5 text-xs text-muted-foreground">
                {review.paused ? "Paused · " : ""}Daily at 9:00 AM
              </p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto text-muted-foreground"
              onClick={() => update({ review: { ...review, paused: !review.paused } })}
            >
              {review.paused ? (
                <>
                  <Play /> Resume
                </>
              ) : (
                <>
                  <Pause /> Pause
                </>
              )}
            </Button>
          </div>
        </section>
      )}
      {!rows.length && !recurring && search && (
        <p className="p-6 text-center text-muted-foreground">No matching tasks</p>
      )}
    </>
  );
}
