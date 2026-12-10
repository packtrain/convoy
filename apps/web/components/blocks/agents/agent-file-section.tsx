"use client";

import { useRef, useState } from "react";
import { useConvex, useMutation, useQuery } from "convex/react";

import { AuthorName } from "@/components/blocks/attribution";
import { SkillFileList } from "@/components/blocks/organization/settings/skills/skill-file-list";
import { PromptContentEditor, boundedPromptEditorClassName } from "@/components/blocks/settings-catalog/settings-prompt-editor";
import { SettingsTwoColumnSection } from "@/components/custom/settings-layout";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/convex/_generated/api";
import type { SkillFile } from "@/convex/lib/contracts/skills";
import { AGENT_FILE_PATHS, MAX_AGENT_FILE_BYTES, agentFileByteLength, isReservedAgentFilePath, type AgentFilePath } from "@/convex/agents/lib/normalize";
import type { AgentFileEdit, AgentFileOwner } from "@/convex/agents/lib/validators";
import { showConvexErrorToast } from "@/lib/errors";
import { formatRelativeTime } from "@/lib/format-relative-time";
import { formatFileSize } from "@/lib/tasks/files";
import { cn } from "@/lib/utils";

const sections: Record<"template" | "copy", Record<AgentFilePath, { title: string; description: string }>> = {
  copy: {
    "SOUL.md": {
      title: "Soul",
      description: "Who the agent is: its voice and how it behaves. Every new thread starts with it. The agent changes it only when someone asks. Saved on its own, not with the form.",
    },
    "MEMORY.md": {
      title: "Memory",
      description: "Facts the agent keeps between threads. It edits this itself, and every new thread starts with it. Saved on its own, not with the form.",
    },
  },
  template: {
    "SOUL.md": {
      title: "Soul",
      description: "Who the agent is: its voice and how it behaves. Projects get it on install, and updating a copy overwrites its soul. Saved on its own, not with the form.",
    },
    "MEMORY.md": {
      title: "Starting memory",
      description: "Facts a copy starts with. Each project then keeps its own memory, and updating a copy never touches it. Saved on its own, not with the form.",
    },
  },
};

function ownerKind(owner: AgentFileOwner) {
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

/** One of an agent's files, saved on its own (docs/specs/agent-files.md#settings-ui). */
export function AgentFileSection({ path, owner, canManage }: { path: AgentFilePath; owner: AgentFileOwner; canManage: boolean }) {
  const { title, description } = sections[ownerKind(owner)][path];
  const noun = title.toLowerCase();
  const file = useAgentFile(owner, path);
  const { edit: editFiles } = useAgentFileActions(owner);
  // `base` is the saved content the edit started from; an edit equal to it is no edit, so live writes show.
  const [draft, setDraft] = useState<{ base: string; value: string } | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  if (file === null) return null;

  const saved = file?.content ?? "";
  const dirty = draft !== null && draft.value !== draft.base;
  const value = dirty ? draft.value : saved;
  const stale = dirty && draft.base !== saved;
  const bytes = agentFileByteLength(value);
  const overCap = bytes > MAX_AGENT_FILE_BYTES;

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
    } catch (error) {
      showConvexErrorToast(error, `Could not save ${noun}`);
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <SettingsTwoColumnSection title={title} description={description}>
      {file === undefined ? (
        <div className="flex flex-col gap-2" aria-label={`Loading ${noun}`}>
          <Skeleton className="h-74 w-full rounded-lg" />
          <div className="flex items-center justify-between gap-3">
            <Skeleton className="h-4 w-40 rounded-sm" />
            {canManage ? <Skeleton className="h-8 w-28 rounded-md" /> : null}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <PromptContentEditor
            value={value}
            disabled={!canManage || isSaving}
            onChange={edit}
            className="h-74"
            editorClassName={boundedPromptEditorClassName}
          />
          {stale ? (
            <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
              <span>{title} changed since you started editing. Saving overwrites that change.</span>
              <Button type="button" size="sm" variant="outline" onClick={() => setDraft(null)}>
                Reload
              </Button>
            </div>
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
              <Button type="button" size="sm" disabled={!dirty || overCap || isSaving} onClick={save}>
                Save {noun}
              </Button>
            ) : null}
          </div>
        </div>
      )}
    </SettingsTwoColumnSection>
  );
}

/** Every file but soul and memory, in the Skill editor's file list; each save is one batch (docs/specs/agent-files.md#settings-ui). */
export function AgentOtherFilesSection({ owner, canManage }: { owner: AgentFileOwner; canManage: boolean }) {
  const summaries = useAgentFileSummaries(owner);
  const { edit: editFiles, read: readFile } = useAgentFileActions(owner);
  // Content each file opened with, so a rename with no edit is a move alone.
  const openedContent = useRef(new Map<string, string>()).current;

  if (summaries === null) return null;
  if (summaries === undefined) {
    return (
      <SettingsTwoColumnSection title="Files" description="Additional files an agent can read on demand. Folders live in the path.">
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
      </SettingsTwoColumnSection>
    );
  }

  async function run(edits: AgentFileEdit[]) {
    try {
      await editFiles(edits);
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
    return edits.length > 0 ? run(edits) : undefined;
  }

  const files = summaries.filter((file) => !isReservedAgentFilePath(file.path));
  return (
    <SkillFileList
      files={files}
      reservedPaths={[...AGENT_FILE_PATHS]}
      readOnly={!canManage}
      loadFile={async (path) => {
        const file = await loadFile(path);
        openedContent.set(path, file.content);
        return file;
      }}
      onSave={save}
      onDelete={(path) => run([{ op: "delete", path }])}
    />
  );
}
