"use client";

import { useState } from "react";
import { WorkspacePreferenceSelector } from "@/components/blocks/agents/agent-automation-fields";
import { ThreadComposer } from "@/components/blocks/thread/thread-composer";
import type { ThreadAgentSelectorAgent } from "@/components/blocks/thread/thread-agent-selector";
import type { WorkingDirectorySelectorProfile } from "@/components/blocks/thread/working-directory-selector";
import { isWorktreeParent } from "@/convex/lib/contracts/validators";
import type { Id } from "@/convex/_generated/dataModel";
import type { StoredComposer } from "@/convex/lib/contracts/storedComposer";
import type { RecurrenceReturn } from "@/convex/tasks/recurrences/lib/validators";
import { DEFAULT_FALLBACK_CLI_TYPE, type CliModel, type CliTypeSlug } from "@/lib/cli-runtime-ui/registry";
import { useOptionalCurrentOrgProject } from "@/lib/routing/current-org-project-context";
import { buildComposerJsonFromPromptContent, createEmptyThreadComposerDocument, type ThreadComposerDocument } from "@/lib/slash-commands/composer";
import { useComposerRuntimeOverrides } from "@/lib/threads/hooks/use-composer-runtime-overrides";
import { buildProjectAgentDraftPatch, type ThreadProjectAgentOption } from "@/lib/threads/draft-flow";

/** The popup's composer draft; profile and path are empty until picked. */
export interface ThreadDraft {
  text: string;
  document: ThreadComposerDocument;
  profileId: string;
  pathId: string;
  workspace?: StoredComposer["workspace"];
  cliType?: CliTypeSlug;
  cliModel?: CliModel;
  cliEffort?: string;
  mode?: string;
}

export function toThreadDraft(thread: RecurrenceReturn["thread"]): ThreadDraft {
  if (!thread) return { text: "", document: createEmptyThreadComposerDocument(), profileId: "", pathId: "" };
  const { prompt, profileId, pathId, workspace, cliType, cliModel, cliEffort, mode } = thread;
  return {
    text: prompt.displayContent,
    document: prompt.composerDocument ?? createEmptyThreadComposerDocument(),
    profileId,
    pathId,
    workspace,
    cliType: cliType as CliTypeSlug | undefined,
    cliModel,
    cliEffort,
    mode,
  };
}

/** What `set` stores. The runtime the composer displays is stored too, so nothing changes at spawn time. */
export function toStoredComposer(draft: ThreadDraft): StoredComposer {
  return {
    prompt: { displayContent: draft.text, ...(draft.document.refs.length > 0 ? { composerDocument: draft.document } : {}) },
    profileId: draft.profileId as Id<"cliProfiles">,
    pathId: draft.pathId,
    // Work locally is stored as no workspace, so picking it back is no change.
    ...(draft.workspace === "worktree" ? { workspace: draft.workspace } : {}),
    cliType: draft.cliType ?? DEFAULT_FALLBACK_CLI_TYPE,
    ...(draft.cliModel ? { cliModel: draft.cliModel } : {}),
    ...(draft.cliEffort ? { cliEffort: draft.cliEffort } : {}),
    ...(draft.mode ? { mode: draft.mode } : {}),
  };
}

/** Compares two drafts by what they would store. Refs by value: Convex and the editor order their keys differently. */
export function threadDraftKey(draft: ThreadDraft): string {
  const { prompt, profileId, pathId, workspace, cliType, cliModel, cliEffort, mode } = toStoredComposer(draft);
  const refs = (prompt.composerDocument?.refs ?? []).map((ref) => Object.entries(ref).sort(([a], [b]) => a.localeCompare(b)));
  return JSON.stringify([prompt.displayContent, refs, profileId, pathId, workspace, cliType, cliModel, cliEffort, mode]);
}

/** Whether the draft's profile and path are among the caller's own, the only ones `set` accepts. */
export function isOwnTarget(draft: Pick<ThreadDraft, "profileId" | "pathId">, profiles: readonly WorkingDirectorySelectorProfile[]): boolean {
  return profiles.some((profile) => profile._id === draft.profileId && profile.paths.some((path) => path.id === draft.pathId));
}

/**
 * Picking an agent, as in the new-thread composer: its automation fills an empty or unedited prompt and
 * the pills, and leaving an agent reverts its unedited seeds. `seeded` means the prompt changed.
 */
export function applyAgentSeed(
  draft: ThreadDraft,
  agents: readonly ThreadProjectAgentOption[],
  change: { from: string | undefined; to: string | undefined }
): { draft: ThreadDraft; seeded: boolean } {
  const patch = buildProjectAgentDraftPatch(change.to, agents, {
    text: draft.text,
    cliType: draft.cliType,
    cliModel: draft.cliModel,
    cliEffort: draft.cliEffort,
    mode: draft.mode,
    baseRef: draft.workspace === "worktree" ? { type: "branch", startFromOrigin: false } : undefined,
    projectAgentId: change.from,
  });
  const next = { ...draft };
  if ("cliType" in patch) next.cliType = patch.cliType;
  if ("cliModel" in patch) next.cliModel = patch.cliModel;
  if ("cliEffort" in patch) next.cliEffort = patch.cliEffort;
  if ("mode" in patch) next.mode = patch.mode;
  if ("baseRef" in patch) next.workspace = patch.baseRef?.type === "branch" ? "worktree" : undefined;
  const seeded = "text" in patch;
  if (seeded) {
    // A non-empty seed is the new agent's prompt; an empty one clears the old seed.
    const prompt = patch.text ? agents.find((agent) => agent._id === change.to)?.automation?.prompt : undefined;
    next.text = patch.text ?? "";
    next.document = prompt?.composerDocument ?? createEmptyThreadComposerDocument();
  }
  return { draft: next, seeded };
}

/** Whether the draft's path is a repository a new worktree can branch off, as `set` requires. */
export function canHoldWorktree(draft: Pick<ThreadDraft, "profileId" | "pathId">, profiles: readonly WorkingDirectorySelectorProfile[]): boolean {
  const paths = profiles.find((profile) => profile._id === draft.profileId)?.paths ?? [];
  const entry = paths.find((path) => path.id === draft.pathId);
  return entry !== undefined && isWorktreeParent(paths, entry);
}

const NOOP_SUBMIT = () => {};

/**
 * The real thread composer in config mode, as Workflow Prompt steps use it (workflow-step-prompt-composer.tsx),
 * plus the working directory, the workspace and the agent. The agent is the task's delegated agent.
 */
export function RecurrenceThreadComposer({
  projectId,
  profiles,
  value,
  onChange,
  projectAgents,
  projectAgentId,
  onProjectAgentChange,
}: {
  projectId: Id<"projects">;
  profiles: WorkingDirectorySelectorProfile[];
  value: ThreadDraft;
  onChange: React.Dispatch<React.SetStateAction<ThreadDraft>>;
  projectAgents: ThreadAgentSelectorAgent[];
  projectAgentId: string | undefined;
  onProjectAgentChange: (projectAgentId: string | undefined) => void;
}) {
  const organizationId = useOptionalCurrentOrgProject()?.organizationId;
  // Seeded once on mount; the editor owns the content afterwards.
  const [initialContent] = useState(() => buildComposerJsonFromPromptContent(value.text, value.document.refs));
  const patch = (fields: Partial<ThreadDraft>) => onChange((prev) => ({ ...prev, ...fields }));
  const runtimeSelectors = useComposerRuntimeOverrides(value, patch);

  return (
    <ThreadComposer
      projectId={projectId}
      organizationId={organizationId}
      onSubmit={NOOP_SUBMIT}
      textareaPlaceholder="Prompt for every occurrence's thread. Type / to insert a saved prompt."
      textareaClassName="min-h-20"
      containerClassName="p-0"
      contentClassName="max-w-none"
      initialInput={value.text}
      initialComposerContent={initialContent}
      onInputChange={(text) => patch({ text })}
      onComposerDocumentChange={(document) => patch({ document })}
      hideAttachmentTools
      hideSubmit
      selectorsProps={{
        ...runtimeSelectors,
        profiles,
        profileId: value.profileId,
        pathId: value.pathId,
        compact: true,
        onPathChange: (profileId, pathId) => patch({ profileId, pathId }),
        projectAgents,
        projectAgentId,
        onProjectAgentChange,
      }}
      extraSelectorTools={
        canHoldWorktree(value, profiles) ? (
          <WorkspacePreferenceSelector value={value.workspace ?? "local"} disabled={false} onChange={(workspace) => patch({ workspace })} />
        ) : null
      }
    />
  );
}
