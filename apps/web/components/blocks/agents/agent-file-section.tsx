"use client";

import { Brain, FileText, Plus, ScrollText, Trash2, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import { toast } from "sonner";

import { AuthorName } from "@/components/blocks/attribution";
import { filePathError } from "@/components/blocks/organization/settings/skills/skill-file-dialog";
import { ExpandablePromptEditor, FileNote, FileTag, boundedPromptEditorClassName } from "@/components/blocks/settings-catalog/settings-prompt-editor";
import { SettingsSectionHeader } from "@/components/custom/settings-layout";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/convex/_generated/api";
import type { SkillFile } from "@/convex/lib/contracts/skills";
import { AGENT_MEMORY_PATH, MAX_AGENT_MEMORY_BYTES, RESERVED_AGENT_FILE_NAMES, agentFileByteLength } from "@/convex/agents/lib/normalize";
import type { AgentFileEdit, AgentFileOwner } from "@/convex/agents/lib/validators";
import { showConvexErrorToast } from "@/lib/errors";
import { formatRelativeTime } from "@/lib/format-relative-time";
import type { useUnsavedChangesGuard } from "@/lib/navigation";
import { formatFileSize } from "@/lib/tasks/files";
import { cn } from "@/lib/utils";

type AgentFileKind = "template" | "copy";

/** The height every agent file editor shares, so switching files keeps the page still. */
const EDITOR_HEIGHT = "h-[min(60vh,560px)]";
const PATH_PLACEHOLDER = "runbooks/release.md";

const memorySection: Record<AgentFileKind, { title: string; description: string; saved: string }> = {
  copy: {
    title: "Memory",
    description: "Facts the agent keeps between threads. It edits this itself, and every new thread starts with it.",
    saved: "Memory saved",
  },
  template: {
    title: "Starting memory",
    description: "Facts a copy starts with. Each workspace then keeps its own memory, and updating a copy never touches it.",
    saved: "Starting memory saved",
  },
};

const otherFiles: Record<AgentFileKind, { description: string; empty: string; saved: string }> = {
  copy: {
    description: "Files the agent reads on demand. Use / to put a file in a folder, like runbooks/release.md.",
    empty: "Runbooks and checklists the agent reads when it needs them. The agent can add its own.",
    saved: "File saved",
  },
  template: {
    description: "Files every workspace gets on install. Updating a copy overwrites them; files only the workspace has are kept.",
    empty: "Runbooks and checklists every copy starts with.",
    saved: "File saved. Workspaces get it when they update.",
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

/** The agent form's prompt editor, shown as `AGENTS.md`; it stays form state and saves with the form. */
export interface AgentPromptPane {
  editor: ReactNode;
  dirty: boolean;
}

/** `file` undefined while it loads; a null path is a new file. `key` changes on every switch. */
type Selection = { kind: "prompt" } | { kind: "memory" } | { kind: "doc"; path: string | null; file?: SkillFile; key: number };

/**
 * Prompt, memory and the other files as one list beside one editor, inside the agent form. Memory and files save on
 * their own; the page owns the leave guard (docs/specs/agent-files.md#settings-ui).
 */
export function AgentFilesSections({
  owner,
  canManage,
  prompt,
  onDirtyChange,
  leaveGuard,
}: {
  owner: AgentFileOwner;
  canManage: boolean;
  /** Left out where the page shows the prompt on its own, as the read-only page does. */
  prompt?: AgentPromptPane;
  onDirtyChange?: (dirty: boolean) => void;
  leaveGuard?: ReturnType<typeof useUnsavedChangesGuard>;
}) {
  const kind = ownerKind(owner);
  const copy = otherFiles[kind];
  // Same query and args as the memory pane's, so the client keeps one subscription.
  const memory = useAgentFile(owner, AGENT_MEMORY_PATH);
  const summaries = useAgentFileSummaries(owner);
  const { edit: editFiles, read: readFile } = useAgentFileActions(owner);
  const firstSelection: Selection = prompt ? { kind: "prompt" } : { kind: "memory" };
  const [selected, setSelected] = useState<Selection>(firstSelection);
  const [awaitingDiscard, setAwaitingDiscard] = useState<(() => void) | null>(null);
  const [pathToDelete, setPathToDelete] = useState<string | null>(null);
  const [memoryDirty, setMemoryDirty] = useState(false);
  const [docDirty, setDocDirty] = useState(false);
  // Bumped on every switch, so a late read never lands on another file.
  const switches = useRef(0);
  useEffect(() => onDirtyChange?.(memoryDirty || docDirty), [onDirtyChange, memoryDirty, docDirty]);

  /** Runs a switch, first asking to drop an open file's unsaved edits. */
  function leaveDoc(then: () => void) {
    if (selected.kind === "doc" && docDirty) return setAwaitingDiscard(() => then);
    then();
  }

  function show(next: Selection) {
    switches.current += 1;
    setDocDirty(false);
    setSelected(next);
  }

  async function openDoc(path: string | null) {
    const request = (switches.current += 1);
    setDocDirty(false);
    setSelected({ kind: "doc", path, key: request, file: path === null ? { path: "", content: "" } : undefined });
    if (path === null) return;
    try {
      const file = await readFile(path);
      if (!file) throw new Error("File not found");
      if (switches.current === request) setSelected({ kind: "doc", path, key: request, file: { path: file.path, content: file.content } });
    } catch (error) {
      showConvexErrorToast(error, "Could not open the file");
      if (switches.current === request) show(firstSelection);
    }
  }

  async function deleteDoc(path: string) {
    setPathToDelete(null);
    try {
      await editFiles([{ op: "delete", path }]);
      toast.success("File deleted");
      // Read at settle time: the person may have switched files while the delete ran.
      setSelected((current) => {
        if (current.kind !== "doc" || current.path !== path) return current;
        switches.current += 1;
        setDocDirty(false);
        return firstSelection;
      });
    } catch (error) {
      showConvexErrorToast(error, "Could not delete the file");
    }
  }

  const docs = (summaries ?? []).filter((file) => file.path !== AGENT_MEMORY_PATH);
  const openPath = selected.kind === "doc" ? selected.path : null;
  const sorted = [...docs].sort((left, right) => left.path.localeCompare(right.path));

  return (
    <section className="grid grid-cols-1 gap-x-8 gap-y-6 border-b border-border pb-8 md:grid-cols-3">
      <div className="flex flex-col gap-4">
        <SettingsSectionHeader
          title="Agent files"
          description={canManage ? "Memory and files save on their own. The prompt saves with the agent." : "What the agent reads."}
        />
        <nav aria-label="Agent files" className="-mx-2 flex flex-col gap-0.5">
          {prompt ? (
            <FileRow
              icon={ScrollText}
              label="Prompt"
              path="AGENTS.md"
              selected={selected.kind === "prompt"}
              dirty={prompt.dirty}
              onSelect={() => leaveDoc(() => show({ kind: "prompt" }))}
            />
          ) : null}
          {memory === null ? null : (
            <FileRow
              icon={Brain}
              label={memorySection[kind].title}
              path={AGENT_MEMORY_PATH}
              selected={selected.kind === "memory"}
              dirty={memoryDirty}
              onSelect={() => leaveDoc(() => show({ kind: "memory" }))}
            />
          )}
          {summaries === null ? null : (
            <>
              <div className="mt-3 flex h-6 items-center justify-between px-2">
                <span className="text-xs font-medium text-muted-foreground">Files</span>
                {canManage ? (
                  <button
                    type="button"
                    className="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => leaveDoc(() => void openDoc(null))}
                  >
                    <Plus aria-hidden className="size-3.5" />
                    <span className="sr-only">New file</span>
                  </button>
                ) : null}
              </div>
              {summaries === undefined ? (
                <div aria-label="Loading files" className="flex flex-col gap-0.5">
                  {[0, 1].map((row) => (
                    <div key={row} className="flex h-8 items-center gap-2 px-2">
                      <Skeleton className="size-4 rounded-sm" />
                      <Skeleton className="h-3 w-32 rounded-sm" />
                    </div>
                  ))}
                </div>
              ) : sorted.length === 0 ? (
                <p className="px-2 text-xs leading-5 text-muted-foreground">{copy.empty}</p>
              ) : (
                sorted.map((file) => (
                  <FileRow
                    key={file.path}
                    icon={FileText}
                    path={file.path}
                    selected={openPath === file.path}
                    dirty={openPath === file.path && docDirty}
                    onSelect={() => (openPath === file.path ? undefined : leaveDoc(() => void openDoc(file.path)))}
                    onDelete={canManage ? () => setPathToDelete(file.path) : undefined}
                  />
                ))
              )}
            </>
          )}
        </nav>
      </div>

      <div className="min-w-0 md:col-span-2">
        {/* Prompt and memory stay mounted, so their drafts survive a switch. */}
        {prompt ? <div hidden={selected.kind !== "prompt"}>{prompt.editor}</div> : null}
        <div hidden={selected.kind !== "memory"}>
          <AgentMemorySection owner={owner} canManage={canManage} onDirtyChange={setMemoryDirty} />
        </div>
        {selected.kind === "doc" ? (
          selected.file ? (
            <AgentDocPane
              key={selected.key}
              file={selected.file}
              takenPaths={docs.map((file) => file.path)}
              canManage={canManage}
              description={copy.description}
              savedMessage={copy.saved}
              onDirtyChange={setDocDirty}
              edit={editFiles}
              onSaved={(path) => setSelected((current) => (current.kind === "doc" ? { ...current, path } : current))}
            />
          ) : (
            <div className="flex flex-col gap-2" aria-label="Loading file">
              <div className="flex h-8 items-center">
                <Skeleton className="h-8 w-64 rounded-md" />
              </div>
              <Skeleton className={cn(EDITOR_HEIGHT, "w-full rounded-lg")} />
            </div>
          )
        ) : null}
      </div>

      <AlertDialog open={awaitingDiscard !== null} onOpenChange={(open) => (open ? null : setAwaitingDiscard(null))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard changes?</AlertDialogTitle>
            <AlertDialogDescription>Your edits to this file will be lost.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                awaitingDiscard?.();
                setAwaitingDiscard(null);
              }}
            >
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={pathToDelete !== null} onOpenChange={(open) => (open ? null : setPathToDelete(null))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete file?</AlertDialogTitle>
            <AlertDialogDescription>Delete {pathToDelete}?</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => (pathToDelete ? void deleteDoc(pathToDelete) : undefined)}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {leaveGuard?.blockedHref ? (
        <ConfirmDialog
          open
          size="md"
          title="Unsaved changes"
          description="An agent file has changes that are not saved yet. Save them first, or leave and lose them."
          cancel={{ label: "Stay" }}
          // `leave` clears the block itself, so the dialog must not also "stay".
          confirm={{ label: "Leave without saving", variant: "destructive", autoCloseOnClick: false, onClick: leaveGuard.leave }}
          onClose={leaveGuard.stay}
        />
      ) : null}
    </section>
  );
}

/** One line: the icon, then a label with its file name muted on the right, or the path alone. Delete shows on hover or focus. */
function FileRow({
  icon: Icon,
  label,
  path,
  selected,
  dirty,
  onSelect,
  onDelete,
}: {
  icon: LucideIcon;
  label?: string;
  path: string;
  selected: boolean;
  dirty: boolean;
  onSelect: () => void;
  onDelete?: () => void;
}) {
  return (
    <div className="group relative">
      <button
        type="button"
        aria-current={selected ? "true" : undefined}
        onClick={onSelect}
        className={cn(
          "flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          onDelete && "pr-9",
          selected ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
        )}
      >
        <Icon aria-hidden className="size-4 shrink-0" />
        {label ? (
          <>
            <span className="font-medium">{label}</span>
            <span className="ml-auto truncate font-mono text-[11px] text-muted-foreground">{path}</span>
          </>
        ) : (
          <span className="min-w-0 flex-1 truncate font-mono text-xs">{path}</span>
        )}
        {dirty ? (
          <span className="size-1.5 shrink-0 rounded-full bg-primary">
            <span className="sr-only">Unsaved changes</span>
          </span>
        ) : null}
      </button>
      {onDelete ? (
        <button
          type="button"
          onClick={onDelete}
          className="absolute top-1/2 right-1 flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:bg-muted hover:text-destructive focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:none)]:opacity-100"
        >
          <Trash2 aria-hidden className="size-3.5" />
          <span className="sr-only">Delete {path}</span>
        </button>
      ) : null}
    </div>
  );
}

/** The agent's MEMORY.md, saved on its own (docs/specs/agent-files.md#settings-ui). */
export function AgentMemorySection({
  owner,
  canManage,
  onDirtyChange,
}: {
  owner: AgentFileOwner;
  canManage: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const path = AGENT_MEMORY_PATH;
  const { title, description, saved: savedMessage } = memorySection[ownerKind(owner)];
  const noun = title.toLowerCase();
  const file = useAgentFile(owner, path);
  const { edit: editFiles } = useAgentFileActions(owner);
  // `base` is the saved content the edit started from; an edit equal to it is no edit, so live writes show.
  const [draft, setDraft] = useState<{ base: string; value: string } | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const editorBox = useRef<HTMLDivElement>(null);
  const dirty = draft !== null && draft.value !== draft.base;
  useEffect(() => onDirtyChange?.(dirty), [onDirtyChange, dirty]);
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
  const overCap = bytes > MAX_AGENT_MEMORY_BYTES;
  const excess = bytes - MAX_AGENT_MEMORY_BYTES;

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

  if (file === undefined) {
    return (
      <div className="flex flex-col gap-2" aria-label={`Loading ${noun}`}>
        <div className="flex h-7 items-center">
          <Skeleton className="h-3 w-16 rounded-sm" />
        </div>
        <Skeleton className={cn(EDITOR_HEIGHT, "w-full rounded-lg")} />
        <div className="flex items-center justify-between gap-3">
          <Skeleton className="h-4 w-40 rounded-sm" />
          {canManage ? <Skeleton className="h-8 w-28 rounded-md" /> : null}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <ExpandablePromptEditor
        label={<FileTag name={path} note={description} />}
        ariaLabel={title}
        dialogTitle={title}
        wideViewAriaLabel={`Open ${noun} editor wide view`}
        editorRef={editorBox}
        value={value}
        disabled={!canManage || isSaving}
        placeholder={canManage ? "Deploy notes go to #releases" : undefined}
        onChange={edit}
        className={EDITOR_HEIGHT}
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
                {title} is over {formatFileSize(MAX_AGENT_MEMORY_BYTES)}. Remove {excess.toLocaleString()} {excess === 1 ? "byte" : "bytes"} to save.
              </p>
            ) : null}
            <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
              <div className="flex min-w-0 flex-wrap items-center gap-x-1">
                <span className={cn(overCap && "text-destructive")}>
                  {formatFileSize(bytes)} of {formatFileSize(MAX_AGENT_MEMORY_BYTES)}
                </span>
                {file.updatedAt !== undefined ? (
                  <>
                    <span aria-hidden>·</span>
                    <AuthorName
                      author={{ attribution: file.updatedAttribution, memberId: file.updatedBy, memberName: file.updatedByName ?? "Unknown", memberAvatarUrl: null }}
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

/**
 * One file other than memory, edited in place: a path, the editor, and its own Save. A rename saves as a `move`, then a
 * `write` when the content changed too, so the server's reserved-path guard applies.
 */
function AgentDocPane({
  file,
  takenPaths,
  canManage,
  description,
  savedMessage,
  onDirtyChange,
  edit,
  onSaved,
}: {
  /** An empty path is a new file. */
  file: SkillFile;
  takenPaths: string[];
  canManage: boolean;
  description: string;
  savedMessage: string;
  onDirtyChange: (dirty: boolean) => void;
  edit: (edits: AgentFileEdit[]) => Promise<unknown>;
  onSaved: (path: string) => void;
}) {
  // `base` is the file as last saved; the draft starts from it again after each save.
  const [base, setBase] = useState(file);
  const [draft, setDraft] = useState(file);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const pathInput = useRef<HTMLInputElement>(null);
  const isNew = base.path === "";
  const dirty = canManage && (draft.path !== base.path || draft.content !== base.content);
  useEffect(() => onDirtyChange(dirty), [onDirtyChange, dirty]);
  useEffect(() => {
    if (isNew) pathInput.current?.focus();
  }, [isNew]);

  async function save() {
    const path = draft.path.trim();
    const problem = filePathError(path, {
      takenPaths: takenPaths.filter((taken) => taken !== base.path),
      sectionPaths: [AGENT_MEMORY_PATH],
      reservedPaths: [...RESERVED_AGENT_FILE_NAMES],
      pathPlaceholder: PATH_PLACEHOLDER,
    });
    if (problem) {
      setError(problem);
      pathInput.current?.focus();
      return;
    }
    const edits: AgentFileEdit[] = [];
    if (!isNew && base.path !== path) edits.push({ op: "move", path: base.path, newPath: path });
    if (isNew || draft.content !== base.content) edits.push({ op: "write", path, content: draft.content });
    if (edits.length === 0) return;
    setPending(true);
    try {
      await edit(edits);
      toast.success(savedMessage);
    } catch (caught) {
      showConvexErrorToast(caught, "Could not save the file");
      return;
    } finally {
      setPending(false);
    }
    const saved = { path, content: draft.content };
    setBase(saved);
    setDraft(saved);
    onSaved(path);
  }

  const readOnly = !canManage || pending;
  return (
    <div className="flex flex-col gap-2">
      <ExpandablePromptEditor
        label={
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <Input
              ref={pathInput}
              aria-label="Path"
              value={draft.path}
              disabled={readOnly}
              placeholder={PATH_PLACEHOLDER}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "agent-file-path-error" : undefined}
              onChange={(event) => {
                setError(null);
                setDraft((current) => ({ ...current, path: event.target.value }));
              }}
              className="h-8 max-w-sm font-mono text-xs"
            />
            <FileNote note={description} />
          </div>
        }
        ariaLabel={draft.path.trim() || "New file"}
        dialogTitle={draft.path.trim() || "New file"}
        wideViewAriaLabel="Open file editor wide view"
        value={draft.content}
        disabled={readOnly}
        onChange={(content) => setDraft((current) => (current.content === content ? current : { ...current, content }))}
        className={EDITOR_HEIGHT}
        editorClassName={boundedPromptEditorClassName}
        footer={
          <>
            {error ? (
              <p id="agent-file-path-error" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
            {canManage ? (
              <div className="flex items-center justify-end gap-2">
                {dirty ? (
                  <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setDraft(base)}>
                    Discard
                  </Button>
                ) : null}
                <Button type="button" size="sm" disabled={!dirty || pending} onClick={() => void save()}>
                  Save file
                </Button>
              </div>
            ) : null}
          </>
        }
      />
    </div>
  );
}
