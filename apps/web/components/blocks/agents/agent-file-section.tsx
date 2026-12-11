"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import { toast } from "sonner";

import { AuthorName } from "@/components/blocks/attribution";
import { SkillFileList } from "@/components/blocks/organization/settings/skills/skill-file-list";
import { ExpandablePromptEditor, boundedPromptEditorClassName } from "@/components/blocks/settings-catalog/settings-prompt-editor";
import { SettingsSectionHeader } from "@/components/custom/settings-layout";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/convex/_generated/api";
import type { SkillFile } from "@/convex/lib/contracts/skills";
import { AGENT_FILE_PATHS, MAX_AGENT_FILE_BYTES, agentFileByteLength, isReservedAgentFilePath, type AgentFilePath } from "@/convex/agents/lib/normalize";
import type { AgentFileEdit, AgentFileOwner } from "@/convex/agents/lib/validators";
import { showConvexErrorToast } from "@/lib/errors";
import { formatRelativeTime } from "@/lib/format-relative-time";
import type { useUnsavedChangesGuard } from "@/lib/navigation";
import { formatFileSize } from "@/lib/tasks/files";
import { cn } from "@/lib/utils";

type AgentFileKind = "template" | "copy";

const sections: Record<AgentFileKind, Record<AgentFilePath, { title: string; description: string; placeholder: string; saved: string }>> = {
  copy: {
    "SOUL.md": {
      title: "Soul",
      description: "Who the agent is: its voice and how it behaves. Every new thread starts with it. The agent changes it only when someone asks.",
      placeholder: "Be direct. Lead with the blocking finding, then the rest.",
      saved: "Soul saved",
    },
    "MEMORY.md": {
      title: "Memory",
      description: "Facts the agent keeps between threads. It edits this itself, and every new thread starts with it.",
      placeholder: "Deploy notes go to #releases",
      saved: "Memory saved",
    },
  },
  template: {
    "SOUL.md": {
      title: "Soul",
      description: "Who the agent is: its voice and how it behaves. Projects get it on install, and updating a copy overwrites its soul.",
      placeholder: "Be direct. Lead with the blocking finding, then the rest.",
      saved: "Soul saved. Projects get it when they update.",
    },
    "MEMORY.md": {
      title: "Starting memory",
      description: "Facts a copy starts with. Each project then keeps its own memory, and updating a copy never touches it.",
      placeholder: "Deploy notes go to #releases",
      saved: "Starting memory saved",
    },
  },
};

const otherFiles: Record<AgentFileKind, { title: string; description: string; empty: string; saved: string }> = {
  copy: {
    title: "Files",
    description: "Files the agent reads on demand. Folders live in the path.",
    empty: "Runbooks and checklists the agent reads when it needs them. The agent can add its own.",
    saved: "File saved",
  },
  template: {
    title: "Files",
    description: "Files every project gets on install. Updating a copy overwrites them; files only the project has are kept.",
    empty: "Runbooks and checklists every copy starts with.",
    saved: "File saved. Projects get it when they update.",
  },
};

function ownerKind(owner: AgentFileOwner): AgentFileKind {
  return "agentId" in owner ? "template" : "copy";
}

/** The live file, from the template's query or the copy's; the other is skipped. */
function useAgentFile(owner: AgentFileOwner, path: string) {
  const template = useQuery(api.agents.agentFiles.readForAgent, "agentId" in owner ? { agentId: owner.agentId, path } : "skip");
  const copy = useQuery(api.agents.agentFiles.readForProjectAgent, "projectAgentId" in owner ? { projectAgentId: owner.projectAgentId, path } : "skip");
  return "agentId" in owner ? template : copy;
}

function useAgentFileSummaries(owner: AgentFileOwner) {
  const template = useQuery(api.agents.agentFiles.listForAgent, "agentId" in owner ? { agentId: owner.agentId } : "skip");
  const copy = useQuery(api.agents.agentFiles.listForProjectAgent, "projectAgentId" in owner ? { projectAgentId: owner.projectAgentId } : "skip");
  return "agentId" in owner ? template : copy;
}

function useAgentFileActions(owner: AgentFileOwner) {
  const convex = useConvex();
  const editTemplate = useMutation(api.agents.agentFiles.editForAgent);
  const editCopy = useMutation(api.agents.agentFiles.editForProjectAgent);
  return {
    edit: (edits: AgentFileEdit[]) =>
      "agentId" in owner ? editTemplate({ agentId: owner.agentId, edits }) : editCopy({ projectAgentId: owner.projectAgentId, edits }),
    read: (path: string) =>
      "agentId" in owner
        ? convex.query(api.agents.agentFiles.readForAgent, { agentId: owner.agentId, path })
        : convex.query(api.agents.agentFiles.readForProjectAgent, { projectAgentId: owner.projectAgentId, path }),
  };
}

type AgentFilesTab = AgentFilePath | "files";

/**
 * Soul, memory and the other files in vertical tabs, inside the agent form above its Save; each saves on its own. Every
 * panel stays mounted so a hidden draft keeps the page's leave guard (docs/specs/agent-files.md#settings-ui).
 */
export function AgentFilesSections({
  owner,
  canManage,
  onDirtyChange,
  leaveGuard,
}: {
  owner: AgentFileOwner;
  canManage: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  leaveGuard?: ReturnType<typeof useUnsavedChangesGuard>;
}) {
  const [dirtyPaths, setDirtyPaths] = useState<Partial<Record<AgentFilePath, boolean>>>({});
  const onPathDirtyChange = useCallback(
    (path: AgentFilePath, dirty: boolean) => setDirtyPaths((current) => (current[path] === dirty ? current : { ...current, [path]: dirty })),
    []
  );
  const dirty = Object.values(dirtyPaths).some(Boolean);
  useEffect(() => onDirtyChange?.(dirty), [onDirtyChange, dirty]);
  const [tab, setTab] = useState<AgentFilesTab>("SOUL.md");
  const kind = ownerKind(owner);
  const tabs: { value: AgentFilesTab; title: string; description: string; panel: ReactNode }[] = [
    ...AGENT_FILE_PATHS.map((path) => ({
      value: path,
      ...sections[kind][path],
      panel: <AgentFileSection path={path} owner={owner} canManage={canManage} onDirtyChange={onPathDirtyChange} />,
    })),
    { value: "files", ...otherFiles[kind], panel: <AgentOtherFilesSection owner={owner} canManage={canManage} /> },
  ];

  return (
    <>
      <SettingsSectionHeader
        title="Agent files"
        description={canManage ? "Each part saves on its own, separate from the agent's Save below." : undefined}
        className="border-t border-border pt-8"
      />
      <Tabs
        orientation="vertical"
        value={tab}
        onValueChange={(value) => setTab(value as AgentFilesTab)}
        className="grid grid-cols-1 gap-x-8 gap-y-6 border-b border-border pb-8 md:grid-cols-3"
      >
        <TabsList aria-label="Agent files" className="w-full items-stretch overflow-hidden rounded-lg border border-border bg-transparent p-0">
          {tabs.map(({ value, title, description }) => (
            <TabsTrigger
              key={value}
              value={value}
              className="group/tab h-auto flex-none flex-col items-start gap-1 whitespace-normal rounded-none border-0 border-b border-border px-4 py-3 text-left font-normal last:border-b-0 hover:bg-muted/50 focus-visible:ring-0 focus-visible:outline-2 focus-visible:-outline-offset-2 data-active:bg-muted dark:data-active:border-border dark:data-active:bg-muted group-data-[variant=default]/tabs-list:data-active:shadow-none"
            >
              <span className="flex items-center gap-1.5 font-mono text-xs uppercase tracking-wider text-muted-foreground group-data-active/tab:text-foreground">
                {title}
                {value !== "files" && dirtyPaths[value] ? (
                  <>
                    <span aria-hidden className="size-1.5 rounded-full bg-warning" />
                    <span className="sr-only">Unsaved changes</span>
                  </>
                ) : null}
              </span>
              <span className="text-xs leading-5 text-muted-foreground">{description}</span>
            </TabsTrigger>
          ))}
        </TabsList>
        {tabs.map(({ value, panel }) => (
          // Mounted while hidden, so a draft survives a switch.
          <TabsContent key={value} value={value} forceMount hidden={tab !== value} className="min-w-0 md:col-span-2">
            {panel}
          </TabsContent>
        ))}
      </Tabs>
      {leaveGuard?.blockedHref ? (
        <ConfirmDialog
          open
          size="md"
          title="Unsaved changes"
          description="The agent's soul or memory has changes that are not saved yet. Save them first, or leave and lose them."
          cancel={{ label: "Stay" }}
          // `leave` clears the block itself, so the dialog must not also "stay".
          confirm={{ label: "Leave without saving", variant: "destructive", autoCloseOnClick: false, onClick: leaveGuard.leave }}
          onClose={leaveGuard.stay}
        />
      ) : null}
    </>
  );
}

/** One of an agent's files, saved on its own (docs/specs/agent-files.md#settings-ui). */
export function AgentFileSection({
  path,
  owner,
  canManage,
  onDirtyChange,
}: {
  path: AgentFilePath;
  owner: AgentFileOwner;
  canManage: boolean;
  onDirtyChange?: (path: AgentFilePath, dirty: boolean) => void;
}) {
  const { title, placeholder, saved: savedMessage } = sections[ownerKind(owner)][path];
  const noun = title.toLowerCase();
  const file = useAgentFile(owner, path);
  const { edit: editFiles } = useAgentFileActions(owner);
  // `base` is the saved content the edit started from; an edit equal to it is no edit, so live writes show.
  const [draft, setDraft] = useState<{ base: string; value: string } | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const editorBox = useRef<HTMLDivElement>(null);
  const dirty = draft !== null && draft.value !== draft.base;
  useEffect(() => onDirtyChange?.(path, dirty), [onDirtyChange, path, dirty]);
  // Discard unmounts itself and Save disables itself, so focus goes back to the editor once it is editable again.
  const [focusRequest, setFocusRequest] = useState(0);
  useEffect(() => {
    if (focusRequest === 0) return;
    const frame = requestAnimationFrame(() => editorBox.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus());
    return () => cancelAnimationFrame(frame);
  }, [focusRequest]);
  const focusEditor = () => setFocusRequest((request) => request + 1);

  if (file === null) return null;

  const saved = file?.content ?? "";
  const value = dirty ? draft.value : saved;
  const stale = dirty && draft.base !== saved;
  const bytes = agentFileByteLength(value);
  const overCap = bytes > MAX_AGENT_FILE_BYTES;
  const excess = bytes - MAX_AGENT_FILE_BYTES;

  function discard() {
    setDraft(null);
    focusEditor();
  }

  function edit(next: string) {
    // The editor echoes the content it was given; that echo is not an edit.
    if (!dirty && next === saved) return;
    setDraft({ base: dirty ? draft.base : saved, value: next });
  }

  async function save() {
    setIsSaving(true);
    try {
      await editFiles([{ op: "write", path, content: value }]);
      setDraft(null);
      toast.success(savedMessage);
    } catch (error) {
      showConvexErrorToast(error, `Could not save ${noun}`);
    } finally {
      setIsSaving(false);
      focusEditor();
    }
  }

  return file === undefined ? (
    <div className="flex flex-col gap-2" aria-label={`Loading ${noun}`}>
      <div className="flex h-7 items-center">
        <Skeleton className="h-3 w-16 rounded-sm" />
      </div>
      <Skeleton className="h-74 w-full rounded-lg" />
      <div className="flex items-center justify-between gap-3">
        <Skeleton className="h-4 w-40 rounded-sm" />
        {canManage ? <Skeleton className="h-8 w-28 rounded-md" /> : null}
      </div>
    </div>
  ) : (
    <div className="flex flex-col gap-2">
      <ExpandablePromptEditor
        label={<span className="font-mono text-xs text-muted-foreground">{path}</span>}
        ariaLabel={title}
        dialogTitle={title}
        wideViewAriaLabel={`Open ${noun} editor wide view`}
        editorRef={editorBox}
        value={value}
        disabled={!canManage || isSaving}
        placeholder={canManage ? placeholder : undefined}
        onChange={edit}
        className="h-74"
        editorClassName={boundedPromptEditorClassName}
        footer={
          <>
            {stale ? (
              <p role="status" className="text-xs text-warning">
                {title} changed since you started editing. Saving overwrites that change; Discard loads it.
              </p>
            ) : null}
            {overCap ? (
              <p role="status" className="text-xs text-destructive">
                {title} is over {formatFileSize(MAX_AGENT_FILE_BYTES)}. Remove {excess.toLocaleString()} {excess === 1 ? "byte" : "bytes"} to save.
              </p>
            ) : null}
            <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
              <div className="flex min-w-0 flex-wrap items-center gap-x-1">
                <span className={cn(overCap && "text-destructive")}>
                  {formatFileSize(bytes)} of {formatFileSize(MAX_AGENT_FILE_BYTES)}
                </span>
                {file.updatedAt !== undefined ? (
                  <>
                    <span aria-hidden>·</span>
                    <AuthorName
                      author={{ attribution: file.updatedAttribution, memberName: file.updatedByName ?? "Unknown", memberAvatarUrl: null }}
                      className="text-xs text-muted-foreground"
                    />
                    <span>· {formatRelativeTime(file.updatedAt)}</span>
                  </>
                ) : null}
              </div>
              {canManage ? (
                <div className="flex shrink-0 items-center gap-2">
                  {dirty ? (
                    <Button type="button" size="sm" variant="ghost" disabled={isSaving} onClick={discard}>
                      Discard
                    </Button>
                  ) : null}
                  <Button type="button" size="sm" disabled={!dirty || overCap || isSaving} onClick={save}>
                    Save {noun}
                  </Button>
                </div>
              ) : null}
            </div>
          </>
        }
      />
    </div>
  );
}

/** Every file but soul and memory, in the Skill editor's file list; each save is one batch (docs/specs/agent-files.md#settings-ui). */
export function AgentOtherFilesSection({ owner, canManage }: { owner: AgentFileOwner; canManage: boolean }) {
  const copy = otherFiles[ownerKind(owner)];
  const summaries = useAgentFileSummaries(owner);
  const { edit: editFiles, read: readFile } = useAgentFileActions(owner);
  // Content each file opened with, so a rename with no edit is a move alone.
  const openedContent = useRef(new Map<string, string>()).current;

  if (summaries === null) return null;
  if (summaries === undefined) {
    return (
      <div className="grid gap-3" aria-label="Loading files">
          <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-background">
            {[0, 1].map((row) => (
              <div key={row} className="flex items-center gap-3 px-4 py-2.5">
                <Skeleton className="size-4 rounded-sm" />
                <Skeleton className="h-4 w-48 rounded-sm" />
              </div>
            ))}
          </div>
          {canManage ? <Skeleton className="h-9 w-28 rounded-md" /> : null}
      </div>
    );
  }

  async function run(edits: AgentFileEdit[], savedMessage: string) {
    try {
      await editFiles(edits);
      toast.success(savedMessage);
    } catch (error) {
      showConvexErrorToast(error, "Could not save the file");
      throw error;
    }
  }

  // A one-shot read when the dialog opens: the list stays small, and the dialog starts from current content.
  async function loadFile(path: string): Promise<SkillFile> {
    try {
      const file = await readFile(path);
      if (!file) throw new Error("File not found");
      return { path: file.path, content: file.content };
    } catch (error) {
      showConvexErrorToast(error, "Could not open the file");
      throw error;
    }
  }

  // A rename is a `move`, so the server refuses one onto SOUL.md or MEMORY.md.
  function save(file: SkillFile, previousPath: string | null) {
    const loaded = previousPath === null ? undefined : openedContent.get(previousPath);
    const edits: AgentFileEdit[] = [];
    if (previousPath !== null && previousPath !== file.path) edits.push({ op: "move", path: previousPath, newPath: file.path });
    if (previousPath === null || file.content !== loaded) edits.push({ op: "write", path: file.path, content: file.content });
    return edits.length > 0 ? run(edits, copy.saved) : undefined;
  }

  const files = summaries.filter((file) => !isReservedAgentFilePath(file.path));
  return (
    <SkillFileList
      files={files}
      reservedPaths={[...AGENT_FILE_PATHS]}
      readOnly={!canManage}
      emptyDescription={copy.empty}
      pathPlaceholder="runbooks/release.md"
      loadFile={async (path) => {
        const file = await loadFile(path);
        openedContent.set(path, file.content);
        return file;
      }}
      onSave={save}
      onDelete={(path) => run([{ op: "delete", path }], "File deleted")}
    />
  );
}
