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
import { AGENT_MEMORY_PATH, MAX_AGENT_MEMORY_BYTES, agentFileByteLength } from "@/convex/agents/lib/normalize";
import { showConvexErrorToast } from "@/lib/errors";
import { formatRelativeTime } from "@/lib/format-relative-time";
import { formatFileSize } from "@/lib/tasks/files";
import { cn } from "@/lib/utils";

/** The Project agent's MEMORY.md, saved on its own (docs/specs/agent-files.md#settings-ui). */
export function AgentMemorySection({ projectAgentId, canManage }: { projectAgentId: Id<"projectAgents">; canManage: boolean }) {
  const memory = useQuery(api.agents.agentFiles.readForProjectAgent, { projectAgentId, path: AGENT_MEMORY_PATH });
  const editFiles = useMutation(api.agents.agentFiles.editForProjectAgent);
  // `base` is the saved content the edit started from; an edit equal to it is no edit, so live writes show.
  const [draft, setDraft] = useState<{ base: string; value: string } | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  if (memory === null) return null;

  const saved = memory?.content ?? "";
  const dirty = draft !== null && draft.value !== draft.base;
  const value = dirty ? draft.value : saved;
  const stale = dirty && draft.base !== saved;
  const bytes = agentFileByteLength(value);
  const overCap = bytes > MAX_AGENT_MEMORY_BYTES;

  function edit(next: string) {
    // The editor echoes the content it was given; that echo is not an edit.
    if (!dirty && next === saved) return;
    setDraft({ base: dirty ? draft.base : saved, value: next });
  }

  async function save() {
    setIsSaving(true);
    try {
      await editFiles({ projectAgentId, edits: [{ op: "write", path: AGENT_MEMORY_PATH, content: value }] });
      setDraft(null);
    } catch (error) {
      showConvexErrorToast(error, "Could not save memory");
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <SettingsTwoColumnSection
      title="Memory"
      description="Facts the agent keeps between threads. It edits this itself, and every new thread starts with it. Saved on its own, not with the form."
    >
      {memory === undefined ? (
        <div className="flex flex-col gap-2" aria-label="Loading memory">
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
              <span>Memory changed since you started editing. Saving overwrites that change.</span>
              <Button type="button" size="sm" variant="outline" onClick={() => setDraft(null)}>
                Reload
              </Button>
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
            <div className="flex min-w-0 flex-wrap items-center gap-x-1">
              <span className={cn(overCap && "text-destructive")}>
                {formatFileSize(bytes)} of {formatFileSize(MAX_AGENT_MEMORY_BYTES)}
              </span>
              {memory.updatedAt !== undefined ? (
                <>
                  <span aria-hidden>·</span>
                  <AuthorName
                    author={{ attribution: memory.updatedAttribution, memberName: memory.updatedByName ?? "Unknown", memberAvatarUrl: null }}
                    className="text-xs text-muted-foreground"
                  />
                  <span>· {formatRelativeTime(memory.updatedAt)}</span>
                </>
              ) : null}
            </div>
            {canManage ? (
              <Button type="button" size="sm" disabled={!dirty || overCap || isSaving} onClick={save}>
                Save memory
              </Button>
            ) : null}
          </div>
        </div>
      )}
    </SettingsTwoColumnSection>
  );
}
