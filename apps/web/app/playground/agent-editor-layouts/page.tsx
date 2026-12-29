"use client";

import { useState, type ReactNode } from "react";
import { ArrowLeft, Brain, FileText, FolderOpen, Plus, ScrollText, Trash2 } from "lucide-react";
import { FileTag, PromptContentEditor, boundedPromptEditorClassName } from "@/components/blocks/settings-catalog/settings-prompt-editor";
import { SettingsActions, SettingsFormGrid, SettingsPageHeader, SettingsTwoColumnSection } from "@/components/custom/settings-layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { AppLink, routeTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";

const PROMPT = `# Release captain

You own the release train for this project.

## Each run
1. Read the open PRs labelled \`release\`.
2. Check CI on each and summarize blockers.
3. Post the summary to the release thread.
`;
const MEMORY = `- Deploy notes go to #releases
- Ana approves hotfixes; anyone else needs two reviews
- The staging deploy takes ~8 minutes, don't poll faster
`;
const DOCS = [
  { path: "runbooks/release.md", content: "# Release runbook\n\n1. Freeze main\n2. Tag\n3. Deploy\n" },
  { path: "checklists/review.md", content: "# Review checklist\n\n- [ ] Tests\n- [ ] Changelog\n" },
];

type Doc = { path: string; content: string };
type Variant = "today" | "side-tabs" | "file-tabs" | "explorer" | "page-tabs";

const VARIANTS: { key: Variant; label: string; blurb: string }[] = [
  { key: "today", label: "Today", blurb: "Prompt, Memory and Files stacked as three sections. Three save models on one long page." },
  {
    key: "side-tabs",
    label: "A · Side tabs",
    blurb: "Your idea. One panel with Prompt, Memory and Files on the left and the editor on the right. Files is still a list with dialogs, so it's a list inside a tab.",
  },
  {
    key: "file-tabs",
    label: "B · File tabs",
    blurb: "The smallest change. One editor slot with AGENTS.md, MEMORY.md and Files tabs above it. Keeps the two-column settings layout.",
  },
  {
    key: "explorer",
    label: "C · File explorer",
    blurb: "Prompt is AGENTS.md and Memory is MEMORY.md, so list them as files. The list sits in the page's left column, where other sections put their title, and the editor fills the right. No dialogs; each file saves on its own, with a dot while it has unsaved edits.",
  },
  {
    key: "page-tabs",
    label: "D · Page tabs",
    blurb: "Split the page itself: General, Prompt, Memory and Files as page tabs, each with a full-height editor. Details stop scrolling away, but the page Save only covers General and Prompt.",
  },
];

function useDocs() {
  const [prompt, setPrompt] = useState(PROMPT);
  const [memory, setMemory] = useState(MEMORY);
  const [docs, setDocs] = useState<Doc[]>(DOCS);
  // Saved copies, so a dirty dot shows on edited files.
  const [saved, setSaved] = useState<Record<string, string>>(() => ({
    "AGENTS.md": PROMPT,
    "MEMORY.md": MEMORY,
    ...Object.fromEntries(DOCS.map((doc) => [doc.path, doc.content])),
  }));
  const files: Doc[] = [{ path: "AGENTS.md", content: prompt }, { path: "MEMORY.md", content: memory }, ...docs];
  const setContent = (path: string, content: string) => {
    if (path === "AGENTS.md") setPrompt(content);
    else if (path === "MEMORY.md") setMemory(content);
    else setDocs((all) => all.map((doc) => (doc.path === path ? { ...doc, content } : doc)));
  };
  const isDirty = (path: string) => files.find((file) => file.path === path)?.content !== saved[path];
  const save = (path: string) => setSaved((all) => ({ ...all, [path]: files.find((file) => file.path === path)?.content ?? "" }));
  const addDoc = () => {
    const path = `notes/new-${docs.length + 1}.md`;
    setDocs((all) => [...all, { path, content: "" }]);
    setSaved((all) => ({ ...all, [path]: "" }));
    return path;
  };
  return { prompt, memory, docs, files, setContent, isDirty, save, addDoc };
}
type DocsState = ReturnType<typeof useDocs>;

function DetailsSection() {
  return (
    <SettingsTwoColumnSection title="Details" description="Name the agent and choose how it appears in catalogs and assignee surfaces.">
      <SettingsFormGrid className="sm:grid-cols-12">
        <div className="grid gap-2 sm:col-span-7">
          <Label>Agent name</Label>
          <div className="flex gap-2">
            <span className="size-9 shrink-0 rounded-md border border-border bg-violet-500" />
            <Input defaultValue="Release captain" />
          </div>
        </div>
        <div className="grid gap-2 sm:col-span-4">
          <Label>Category</Label>
          <Input defaultValue="Engineering" />
        </div>
        <div className="col-span-full grid gap-2">
          <Label>Description</Label>
          <Textarea defaultValue="Runs the release train and reports blockers." />
        </div>
      </SettingsFormGrid>
    </SettingsTwoColumnSection>
  );
}

function PageActions() {
  return (
    <SettingsActions
      start={
        <Button type="button" variant="destructive">
          <Trash2 className="size-4" />
          Delete
        </Button>
      }
    >
      <Button type="button" variant="outline">
        Cancel
      </Button>
      <Button type="button">Save</Button>
    </SettingsActions>
  );
}

function Editor({ value, onChange, className }: { value: string; onChange: (value: string) => void; className?: string }) {
  return <PromptContentEditor value={value} onChange={onChange} className={cn("h-[460px]", className)} editorClassName={boundedPromptEditorClassName} />;
}

function DirtyDot({ on }: { on: boolean }) {
  return on ? <span aria-label="Unsaved changes" className="size-1.5 shrink-0 rounded-full bg-primary" /> : null;
}

/** Byte count left, the file's own Save right, under an editor that saves apart from the page. */
function FileFooter({ docs, path, note }: { docs: DocsState; path: string; note?: string }) {
  const content = docs.files.find((file) => file.path === path)?.content ?? "";
  const dirty = docs.isDirty(path);
  return (
    <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
      <span>
        {new Blob([content]).size} B of 16 KB · {note ?? "Claude for Ana · 2h ago"}
      </span>
      <Button type="button" size="sm" disabled={!dirty} onClick={() => docs.save(path)}>
        Save file
      </Button>
    </div>
  );
}

function DocList({ docs, onOpen }: { docs: DocsState; onOpen: (path: string) => void }) {
  return (
    <div className="grid gap-3">
      <div className="divide-y divide-border overflow-hidden rounded-lg border border-border">
        {docs.docs.map((doc) => (
          <button key={doc.path} type="button" onClick={() => onOpen(doc.path)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm hover:bg-muted/50">
            <FileText className="size-4 text-muted-foreground" />
            <span className="font-mono text-xs">{doc.path}</span>
          </button>
        ))}
      </div>
      <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => onOpen(docs.addDoc())}>
        <Plus className="size-4" /> Add file
      </Button>
    </div>
  );
}

// ─── Today ──────────────────────────────────────────────────────────────

function Today({ docs }: { docs: DocsState }) {
  return (
    <>
      <SettingsTwoColumnSection title="Prompt" description="Write the working prompt that will be copied into project agents." className="border-b-0">
        <div className="grid gap-2">
          <FileTag name="AGENTS.md" />
          <Editor value={docs.prompt} onChange={(value) => docs.setContent("AGENTS.md", value)} />
        </div>
      </SettingsTwoColumnSection>
      <SettingsTwoColumnSection title="Memory" description="Facts the agent keeps between threads. It edits this itself." className="border-b-0">
        <div className="grid gap-2">
          <FileTag name="MEMORY.md" />
          <Editor value={docs.memory} onChange={(value) => docs.setContent("MEMORY.md", value)} className="h-74" />
          <FileFooter docs={docs} path="MEMORY.md" />
        </div>
      </SettingsTwoColumnSection>
      <SettingsTwoColumnSection title="Files" description="Files the agent reads on demand. Each opens in a dialog.">
        <DocList docs={docs} onOpen={() => undefined} />
      </SettingsTwoColumnSection>
    </>
  );
}

// ─── A · Side tabs ──────────────────────────────────────────────────────

const SIDE_TABS = [
  { key: "prompt", label: "Prompt", hint: "AGENTS.md", icon: ScrollText },
  { key: "memory", label: "Memory", hint: "MEMORY.md", icon: Brain },
  { key: "files", label: "Files", hint: "", icon: FolderOpen },
] as const;

function SideTabs({ docs }: { docs: DocsState }) {
  const [tab, setTab] = useState<(typeof SIDE_TABS)[number]["key"]>("prompt");
  const [openDoc, setOpenDoc] = useState<string | null>(null);
  const dirty = { prompt: docs.isDirty("AGENTS.md"), memory: docs.isDirty("MEMORY.md"), files: docs.docs.some((doc) => docs.isDirty(doc.path)) };
  return (
    <section className="grid gap-4 border-b border-border pb-8">
      <div>
        <h2 className="text-base font-semibold leading-7">Instructions</h2>
        <p className="mt-1 text-sm leading-6 text-muted-foreground">What the agent reads at the start of every thread, and what it reads on demand.</p>
      </div>
      <div className="grid overflow-hidden rounded-lg border border-border md:grid-cols-[200px_minmax(0,1fr)]">
        <nav className="flex gap-1 border-b border-border bg-muted/20 p-2 md:flex-col md:border-r md:border-b-0">
          {SIDE_TABS.map(({ key, label, hint, icon: Icon }) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                setTab(key);
                setOpenDoc(null);
              }}
              className={cn(
                "flex items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm",
                tab === key ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
              )}
            >
              <Icon className="size-4 shrink-0" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium">{label}</span>
                <span className="font-mono text-[11px] text-muted-foreground">{hint || `${docs.docs.length} files`}</span>
              </span>
              <DirtyDot on={dirty[key]} />
            </button>
          ))}
        </nav>
        <div className="grid min-w-0 gap-2 p-4">
          {tab === "prompt" ? (
            <>
              <p className="text-xs text-muted-foreground">Saves with the agent&apos;s Save below.</p>
              <Editor value={docs.prompt} onChange={(value) => docs.setContent("AGENTS.md", value)} />
            </>
          ) : tab === "memory" ? (
            <>
              <p className="text-xs text-muted-foreground">The agent edits this itself. Saves on its own.</p>
              <Editor value={docs.memory} onChange={(value) => docs.setContent("MEMORY.md", value)} />
              <FileFooter docs={docs} path="MEMORY.md" />
            </>
          ) : openDoc ? (
            <>
              <button type="button" onClick={() => setOpenDoc(null)} className="flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
                <ArrowLeft className="size-3.5" /> All files
              </button>
              <Input defaultValue={openDoc} className="font-mono text-xs" />
              <Editor value={docs.files.find((file) => file.path === openDoc)?.content ?? ""} onChange={(value) => docs.setContent(openDoc, value)} />
              <FileFooter docs={docs} path={openDoc} note="Agent reads it on demand" />
            </>
          ) : (
            <DocList docs={docs} onOpen={setOpenDoc} />
          )}
        </div>
      </div>
    </section>
  );
}

// ─── B · File tabs ──────────────────────────────────────────────────────

function FileTabs({ docs }: { docs: DocsState }) {
  const [tab, setTab] = useState("AGENTS.md");
  const descriptions: Record<string, string> = {
    "AGENTS.md": "The working prompt, copied into project agents. Saves with the agent.",
    "MEMORY.md": "Facts the agent keeps between threads. It edits this itself; saves on its own.",
    files: "Runbooks and checklists the agent reads on demand. Each saves when its dialog closes.",
  };
  return (
    <SettingsTwoColumnSection title="Instructions" description={descriptions[tab]}>
      <Tabs value={tab} onValueChange={setTab} className="gap-3">
        <TabsList variant="line" className="w-full justify-start border-b border-border">
          <TabsTrigger value="AGENTS.md" className="flex-initial font-mono text-xs">
            AGENTS.md <DirtyDot on={docs.isDirty("AGENTS.md")} />
          </TabsTrigger>
          <TabsTrigger value="MEMORY.md" className="flex-initial font-mono text-xs">
            MEMORY.md <DirtyDot on={docs.isDirty("MEMORY.md")} />
          </TabsTrigger>
          <TabsTrigger value="files" className="flex-initial text-xs">
            Files <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground">{docs.docs.length}</span>
          </TabsTrigger>
        </TabsList>
      </Tabs>
      <div className="mt-3 grid gap-2">
        {tab === "files" ? (
          <DocList docs={docs} onOpen={() => undefined} />
        ) : (
          <>
            <Editor value={tab === "AGENTS.md" ? docs.prompt : docs.memory} onChange={(value) => docs.setContent(tab, value)} />
            {tab === "MEMORY.md" ? <FileFooter docs={docs} path="MEMORY.md" /> : null}
          </>
        )}
      </div>
    </SettingsTwoColumnSection>
  );
}

// ─── C · File explorer ──────────────────────────────────────────────────

const PINNED_ABOUT: Record<string, string> = {
  "AGENTS.md": "The working prompt. Every thread starts with it.",
  "MEMORY.md": "Facts the agent keeps between threads. It edits this itself.",
};

/** One line: icon, then the label (Prompt, Memory) with its file name muted, or just the path. */
function TreeRow({ path, label, icon: Icon, selected, dirty, onSelect }: { path: string; label?: string; icon: typeof ScrollText; selected: boolean; dirty: boolean; onSelect: (path: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onSelect(path)}
      aria-current={selected ? "true" : undefined}
      className={cn(
        "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm",
        selected ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
      )}
    >
      <Icon className="size-4 shrink-0" />
      {label ? (
        <>
          <span className="font-medium">{label}</span>
          <span className="ml-auto truncate font-mono text-[11px] text-muted-foreground">{path}</span>
        </>
      ) : (
        <span className="min-w-0 flex-1 truncate font-mono text-xs">{path}</span>
      )}
      <DirtyDot on={dirty} />
    </button>
  );
}

/** The settings grid's left column holds the file list instead of a section title; the editor fills the right two-thirds. */
function Explorer({ docs }: { docs: DocsState }) {
  const [selected, setSelected] = useState("AGENTS.md");
  const file = docs.files.find((entry) => entry.path === selected) ?? docs.files[0];
  const pinned = PINNED_ABOUT[file.path];
  const rowProps = (path: string) => ({ selected: selected === path, dirty: docs.isDirty(path), onSelect: setSelected });

  return (
    <section className="grid grid-cols-1 gap-x-8 gap-y-6 border-b border-border pb-8 md:grid-cols-3">
      <div className="flex flex-col gap-4">
        <div>
          <h2 className="text-base font-semibold leading-7">Agent files</h2>
          <p className="mt-1 text-sm leading-6 text-muted-foreground">Everything the agent reads. Each file saves on its own.</p>
        </div>
        <nav aria-label="Agent files" className="-mx-2 flex flex-col gap-0.5">
          <TreeRow path="AGENTS.md" label="Prompt" icon={ScrollText} {...rowProps("AGENTS.md")} />
          <TreeRow path="MEMORY.md" label="Memory" icon={Brain} {...rowProps("MEMORY.md")} />
          <div className="mt-3 flex h-6 items-center justify-between px-2">
            <span className="text-xs font-medium text-muted-foreground">Files</span>
            <button
              type="button"
              aria-label="New file"
              onClick={() => setSelected(docs.addDoc())}
              className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <Plus className="size-3.5" />
            </button>
          </div>
          {docs.docs.map((doc) => (
            <TreeRow key={doc.path} path={doc.path} icon={FileText} {...rowProps(doc.path)} />
          ))}
        </nav>
      </div>
      <div className="grid min-w-0 content-start gap-2 md:col-span-2">
        <div className="flex min-h-8 items-center justify-between gap-3">
          {pinned ? (
            <>
              <FileTag name={file.path} />
              <p className="truncate text-xs text-muted-foreground">{pinned}</p>
            </>
          ) : (
            <>
              <Input defaultValue={file.path} key={file.path} className="h-8 max-w-sm font-mono text-xs" aria-label="Path" />
              <Button type="button" variant="ghost" size="sm" className="text-muted-foreground">
                <Trash2 className="size-4" /> Delete
              </Button>
            </>
          )}
        </div>
        <Editor key={file.path} value={file.content} onChange={(value) => docs.setContent(file.path, value)} />
        <FileFooter docs={docs} path={file.path} note={file.path === "MEMORY.md" ? undefined : "Gecko Zero · 3d ago"} />
      </div>
    </section>
  );
}

// ─── D · Page tabs ──────────────────────────────────────────────────────

function PageTabs({ docs }: { docs: DocsState }) {
  const [tab, setTab] = useState("general");
  return (
    <div className="grid gap-6">
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList variant="underline" className="w-full justify-start border-b border-border">
          <TabsTrigger value="general">General</TabsTrigger>
          <TabsTrigger value="prompt">
            Prompt <DirtyDot on={docs.isDirty("AGENTS.md")} />
          </TabsTrigger>
          <TabsTrigger value="memory">
            Memory <DirtyDot on={docs.isDirty("MEMORY.md")} />
          </TabsTrigger>
          <TabsTrigger value="files">
            Files <span className="text-xs text-muted-foreground">{docs.docs.length}</span>
          </TabsTrigger>
        </TabsList>
      </Tabs>
      {tab === "general" ? (
        <DetailsSection />
      ) : tab === "prompt" ? (
        <div className="grid gap-2">
          <FileTag name="AGENTS.md" />
          <Editor value={docs.prompt} onChange={(value) => docs.setContent("AGENTS.md", value)} className="h-[min(70vh,640px)]" />
        </div>
      ) : tab === "memory" ? (
        <div className="grid gap-2">
          <FileTag name="MEMORY.md" />
          <Editor value={docs.memory} onChange={(value) => docs.setContent("MEMORY.md", value)} className="h-[min(70vh,640px)]" />
          <FileFooter docs={docs} path="MEMORY.md" />
        </div>
      ) : (
        <DocList docs={docs} onOpen={() => undefined} />
      )}
      {tab === "general" || tab === "prompt" ? <PageActions /> : null}
    </div>
  );
}

// ─── Page ───────────────────────────────────────────────────────────────

const LAYOUTS: Record<Variant, (props: { docs: DocsState }) => ReactNode> = {
  today: Today,
  "side-tabs": SideTabs,
  "file-tabs": FileTabs,
  explorer: Explorer,
  "page-tabs": PageTabs,
};

export default function AgentEditorLayoutsPlaygroundPage() {
  const [variant, setVariant] = useState<Variant>("explorer");
  const docs = useDocs();
  const Layout = LAYOUTS[variant];
  const current = VARIANTS.find((entry) => entry.key === variant);

  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:px-8 sm:py-12">
        <header className="space-y-4">
          <AppLink href={routeTarget("/playground")} className="inline-flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground">
            <ArrowLeft aria-hidden="true" className="size-3.5" /> Playground
          </AppLink>
          <h1 className="text-2xl font-semibold">Agent editor layouts</h1>
          <p className="max-w-2xl text-sm leading-6 text-muted-foreground">
            Ways to fold Prompt, Memory and Files into one place on the agent edit page. Edits are local; a dot marks a file with unsaved edits.
          </p>
          <div className="flex flex-wrap gap-1 rounded-lg border border-border bg-muted/20 p-1">
            {VARIANTS.map((entry) => (
              <button
                key={entry.key}
                type="button"
                onClick={() => setVariant(entry.key)}
                className={cn("rounded-md px-3 py-1.5 text-sm", entry.key === variant ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground")}
              >
                {entry.label}
              </button>
            ))}
          </div>
          <p className="max-w-3xl text-sm leading-6 text-muted-foreground">{current?.blurb}</p>
        </header>

        <div className="mx-auto flex w-full max-w-4xl flex-col gap-8 rounded-xl border border-dashed border-border p-6">
          <SettingsPageHeader title="Release captain" breadcrumb={{ parent: { href: "#", label: "Agents" }, page: "Edit" }} />
          {variant === "page-tabs" ? (
            <Layout docs={docs} />
          ) : (
            <>
              <DetailsSection />
              <Layout docs={docs} />
              <PageActions />
            </>
          )}
        </div>
      </div>
    </main>
  );
}
