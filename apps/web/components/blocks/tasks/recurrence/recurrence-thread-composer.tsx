"use client";

import { useState } from "react";
import { ThreadComposer } from "@/components/blocks/thread/thread-composer";
import type { WorkingDirectorySelectorProfile } from "@/components/blocks/thread/working-directory-selector";
import type { Id } from "@/convex/_generated/dataModel";
import type { StoredComposer } from "@/convex/lib/contracts/storedComposer";
import type { RecurrenceReturn } from "@/convex/tasks/recurrences/lib/validators";
import { DEFAULT_FALLBACK_CLI_TYPE, type CliModel, type CliTypeSlug } from "@/lib/cli-runtime-ui/registry";
import { useOptionalCurrentOrgProject } from "@/lib/routing/current-org-project-context";
import { buildComposerJsonFromPromptContent, createEmptyThreadComposerDocument, type ThreadComposerDocument } from "@/lib/slash-commands/composer";
import { useComposerRuntimeOverrides } from "@/lib/threads/hooks/use-composer-runtime-overrides";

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
    ...(draft.workspace ? { workspace: draft.workspace } : {}),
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

const NOOP_SUBMIT = () => {};

/**
 * The real thread composer in config mode, as Workflow Prompt steps use it (workflow-step-prompt-composer.tsx),
 * plus the working directory: a Recurrence stores the Acting user's CLI profile and path.
 */
export function RecurrenceThreadComposer({
  projectId,
  profiles,
  value,
  onChange,
}: {
  projectId: Id<"projects">;
  profiles: WorkingDirectorySelectorProfile[];
  value: ThreadDraft;
  onChange: React.Dispatch<React.SetStateAction<ThreadDraft>>;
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
      }}
    />
  );
}
