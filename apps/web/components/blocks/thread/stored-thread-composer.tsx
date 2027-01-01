"use client";

import { useState } from "react";
import { WorkspacePreferenceSelector } from "@/components/blocks/agents/agent-automation-fields";
import { EventVariablesProvider, type EventVariablesValue } from "@/components/blocks/thread/event-variables";
import { ThreadComposer } from "@/components/blocks/thread/thread-composer";
import type { ThreadAgentSelectorAgent } from "@/components/blocks/thread/thread-agent-selector";
import type { WorkingDirectorySelectorProfile } from "@/components/blocks/thread/working-directory-selector";
import { isWorktreeParent } from "@/convex/lib/contracts/validators";
import type { Id } from "@/convex/_generated/dataModel";
import type { WorkflowDefinition } from "@/convex/lib/contracts/workflowDefinition";
import type { StoredComposer } from "@/convex/lib/contracts/storedComposer";
import { DEFAULT_FALLBACK_CLI_TYPE, type CliModel, type CliTypeSlug } from "@/lib/cli-runtime-ui/registry";
import { useOptionalCurrentOrgProject } from "@/lib/routing/current-org-project-context";
import { buildComposerJsonFromPromptContent, createEmptyThreadComposerDocument, type ThreadComposerDocument } from "@/lib/slash-commands/composer";
import { useComposerRuntimeOverrides } from "@/lib/threads/hooks/use-composer-runtime-overrides";
import { buildProjectAgentDraftPatch, workflowDraftSeed, type ThreadProjectAgentOption } from "@/lib/threads/draft-flow";
import type { ComposerWorkflowSelection } from "@/lib/threads/hooks/use-workflow-run-composer";

/** The composer draft; profile and path are empty until picked. */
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
  /** Set: every Occurrence starts this Workflow's run. */
  workflow?: ComposerWorkflowSelection;
}

/** A stored composer as the draft the composer edits; a Recurrence's carries its Workflow. */
export function toThreadDraft(
  thread: (StoredComposer & { workflowId?: Id<"workflows">; workflow?: { name: string | null; color?: string } | null }) | null | undefined
): ThreadDraft {
  if (!thread) return { text: "", document: createEmptyThreadComposerDocument(), profileId: "", pathId: "" };
  const { prompt, profileId, pathId, workspace, cliType, cliModel, cliEffort, mode, workflowId, workflow } = thread;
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
    ...(workflowId ? { workflow: { _id: workflowId, name: workflow?.name ?? "Deleted workflow", color: workflow?.color } } : {}),
  };
}

/** What a Recurrence or Automation stores. The runtime the composer displays is stored too, so nothing changes at spawn time. */
export function toStoredComposer(draft: ThreadDraft): StoredComposer & { workflowId?: Id<"workflows"> } {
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
    ...(draft.workflow ? { workflowId: draft.workflow._id } : {}),
  };
}

/** Compares two drafts by what they would store. Refs by value: Convex and the editor order their keys differently. */
export function threadDraftKey(draft: ThreadDraft): string {
  const { prompt, profileId, pathId, workspace, cliType, cliModel, cliEffort, mode, workflowId } = toStoredComposer(draft);
  const refs = (prompt.composerDocument?.refs ?? []).map((ref) => Object.entries(ref).sort(([a], [b]) => a.localeCompare(b)));
  return JSON.stringify([prompt.displayContent, refs, profileId, pathId, workspace, cliType, cliModel, cliEffort, mode, workflowId]);
}

/** Whether the draft's profile and path are among the caller's own, the only ones saving accepts. */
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

/** What the last workflow pick wrote: its prompt, and the workspace it replaced. Undone on deselect while unedited. */
export type WorkflowSeedState = { text: string | null; replacedWorkspace?: { previous: ThreadDraft["workspace"] } };

/** Picking a workflow, as in the new-thread composer (`workflowDraftSeed`); null deselects. `seeded`: the prompt changed. */
export function applyWorkflowSeed(
  draft: ThreadDraft,
  workflow: (ComposerWorkflowSelection & { draftDefinition: WorkflowDefinition }) | null,
  state: WorkflowSeedState
): { draft: ThreadDraft; state: WorkflowSeedState; seeded: boolean } {
  const untouched = draft.text === "" || draft.text === state.text;
  if (!workflow) {
    const next = { ...draft, workflow: undefined };
    if (state.replacedWorkspace && draft.workspace === "worktree") next.workspace = state.replacedWorkspace.previous;
    const clears = state.text !== null && draft.text === state.text;
    if (clears) Object.assign(next, { text: "", document: createEmptyThreadComposerDocument() });
    return { draft: next, state: { text: null }, seeded: clears };
  }
  const seed = workflowDraftSeed(workflow.draftDefinition);
  const next: ThreadDraft = { ...draft, ...seed.runtime, workflow: { _id: workflow._id, name: workflow.name, color: workflow.color } };
  const replacedWorkspace = state.replacedWorkspace ?? (seed.runInNewWorktree && draft.workspace !== "worktree" ? { previous: draft.workspace } : undefined);
  if (seed.runInNewWorktree) next.workspace = "worktree";
  if (!untouched) return { draft: next, state: { ...state, replacedWorkspace }, seeded: false };
  next.text = seed.prompt?.displayContent ?? "";
  next.document = seed.prompt?.composerDocument ?? createEmptyThreadComposerDocument();
  return { draft: next, state: { text: next.text, replacedWorkspace }, seeded: true };
}

/** Whether the draft's path is a repository a new worktree can branch off, as saving requires. */
export function canHoldWorktree(draft: Pick<ThreadDraft, "profileId" | "pathId">, profiles: readonly WorkingDirectorySelectorProfile[]): boolean {
  const paths = profiles.find((profile) => profile._id === draft.profileId)?.paths ?? [];
  const entry = paths.find((path) => path.id === draft.pathId);
  return entry !== undefined && isWorktreeParent(paths, entry);
}

const NOOP_SUBMIT = () => {};
const WORKTREE_ONLY = { kind: "worktree" as const };

/**
 * The real thread composer in config mode, as Workflow Prompt steps use it (workflow-step-prompt-composer.tsx),
 * plus the working directory, the workspace and the agent. Shared by Recurrences and Automations.
 * Without `onWorkflowChange` it offers no Workflow.
 */
export function StoredThreadComposer({
  projectId,
  profiles,
  value,
  onChange,
  projectAgents,
  projectAgentId,
  onProjectAgentChange,
  onWorkflowChange,
  placeholder,
  promptReplacement,
  worktreeOnly = false,
  variables = null,
  seedKey,
}: {
  projectId: Id<"projects">;
  profiles: WorkingDirectorySelectorProfile[];
  value: ThreadDraft;
  onChange: React.Dispatch<React.SetStateAction<ThreadDraft>>;
  projectAgents: ThreadAgentSelectorAgent[];
  projectAgentId: string | undefined;
  onProjectAgentChange: (projectAgentId: string | undefined) => void;
  onWorkflowChange?: (workflow: ComposerWorkflowSelection | null) => void;
  placeholder: string;
  /** Shown in place of the prompt, for an Action whose prompt Convoy builds. */
  promptReplacement?: React.ReactNode;
  /** The Action always runs in a new worktree, so there is no workspace to pick. */
  worktreeOnly?: boolean;
  /** The event's fields that the prompt can name, for an Automation. */
  variables?: EventVariablesValue | null;
  /** Changes when the host rewrites the prompt: the editor owns it otherwise. */
  seedKey: string | number;
}) {
  const orgProject = useOptionalCurrentOrgProject();
  const seedOf = () => ({ seedKey, content: buildComposerJsonFromPromptContent(value.text, value.document.refs) });
  const [seed, setSeed] = useState(seedOf);
  if (seed.seedKey !== seedKey) setSeed(seedOf());
  const patch = (fields: Partial<ThreadDraft>) => onChange((prev) => ({ ...prev, ...fields }));
  const runtimeSelectors = useComposerRuntimeOverrides(value, patch);

  return (
    <EventVariablesProvider value={variables}>
      <ThreadComposer
        projectId={projectId}
        organizationId={orgProject?.organizationId}
        onSubmit={NOOP_SUBMIT}
        textareaPlaceholder={placeholder}
        textareaClassName="min-h-20"
        containerClassName="p-0"
        contentClassName="max-w-none"
        initialInput={value.text}
        seedKey={seedKey}
        initialComposerContent={seed.content}
        onInputChange={(text) => patch({ text })}
        onComposerDocumentChange={(document) => patch({ document })}
        hideAttachmentTools
        hideSubmit
        inputReplacement={promptReplacement}
        // The summary would read the repository path as Work locally.
        readOnlyWorkspace={worktreeOnly ? WORKTREE_ONLY : undefined}
        workflowSelector={
          orgProject?.projectAlias && onWorkflowChange
            ? {
                projectId,
                organizationSlug: orgProject.organizationSlug,
                projectAlias: orgProject.projectAlias,
                value: value.workflow ?? null,
                onChange: onWorkflowChange,
              }
            : undefined
        }
        selectorsProps={{
          ...runtimeSelectors,
          profiles,
          profileId: value.profileId,
          pathId: value.pathId,
          onPathChange: (profileId, pathId) => patch({ profileId, pathId }),
          projectAgents,
          projectAgentId,
          onProjectAgentChange,
        }}
        workspaceSelector={
          canHoldWorktree(value, profiles) && !worktreeOnly ? (
            <WorkspacePreferenceSelector value={value.workspace ?? "local"} disabled={false} onChange={(workspace) => patch({ workspace })} />
          ) : null
        }
      />
    </EventVariablesProvider>
  );
}
