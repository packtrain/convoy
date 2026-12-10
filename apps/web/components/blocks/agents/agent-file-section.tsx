"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";

import { AuthorName } from "@/components/blocks/attribution";
import { PromptContentEditor, boundedPromptEditorClassName } from "@/components/blocks/settings-catalog/settings-prompt-editor";
import { SettingsTwoColumnSection } from "@/components/custom/settings-layout";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { MAX_AGENT_FILE_BYTES, agentFileByteLength, type AgentFilePath } from "@/convex/agents/lib/normalize";
import { showConvexErrorToast } from "@/lib/errors";
import { formatRelativeTime } from "@/lib/format-relative-time";
import { formatFileSize } from "@/lib/tasks/files";
import { cn } from "@/lib/utils";

const sections: Record<AgentFilePath, { title: string; description: string }> = {
  "SOUL.md": {
    title: "Soul",
    description: "Who the agent is: its voice and how it behaves. Every new thread starts with it. The agent changes it only when someone asks. Saved on its own, not with the form.",
  },
  "MEMORY.md": {
    title: "Memory",
    description: "Facts the agent keeps between threads. It edits this itself, and every new thread starts with it. Saved on its own, not with the form.",
  },
};

/** One of the Project agent's files, saved on its own (docs/specs/agent-files.md#settings-ui). */
export function AgentFileSection({ path, projectAgentId, canManage }: { path: AgentFilePath; projectAgentId: Id<"projectAgents">; canManage: boolean }) {
  const { title, description } = sections[path];
  const noun = title.toLowerCase();
  const file = useQuery(api.agents.agentFiles.readForProjectAgent, { projectAgentId, path });
  const editFiles = useMutation(api.agents.agentFiles.editForProjectAgent);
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
      await editFiles({ projectAgentId, edits: [{ op: "write", path, content: value }] });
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
