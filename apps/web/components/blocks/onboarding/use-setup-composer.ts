"use client";

import { useCallback, useMemo, type ComponentProps } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ThreadComposer } from "@/components/blocks/thread/thread-composer";
import { useThreadDraft } from "@/components/blocks/thread/thread-draft-provider";
import { toast } from "@/lib/toast";
import { useCliProfiles } from "@/lib/threads/hooks/use-cli-profiles";
import { useCreateThreadSubmit } from "@/lib/threads/hooks/use-create-thread-submit";
import { useNewThreadComposer } from "@/lib/threads/hooks/use-new-thread-composer";
import { useRememberedNewThreadCliModels } from "@/lib/threads/hooks/use-remembered-new-thread-cli-models";
import { useThreadMessageAttachmentUpload } from "@/lib/threads/hooks/use-thread-message-attachment-upload";
import { buildHandleThreadComposerAttachmentsChange } from "@/lib/threads/message-attachments";
import { DEFAULT_FALLBACK_CLI_TYPE } from "@/lib/threads/types";

const SETUP_DRAFT_KEY = "onboarding";

type Options = {
  projectId: Id<"projects">;
  organizationId: Id<"organizations">;
  onCreated: (threadId: Id<"cliThreads">) => Promise<void>;
  onInputChange: (text: string) => void;
};

/** The goal step's real new-thread composer, wired as in the quick-thread dialog (docs/specs/onboarding.md#what-are-you-building). */
export function useSetupComposer({ projectId, organizationId, onCreated, onInputChange }: Options) {
  const { profiles, isLoading } = useCliProfiles(projectId, { withModelCatalogs: true });
  const projectAgents = useQuery(api.agents.projectAgents.listByProject, { projectId });
  const { draft, setDraft } = useThreadDraft(SETUP_DRAFT_KEY);
  const { rememberedCliModels, rememberedCliEfforts, rememberedCliType, rememberCliModel } = useRememberedNewThreadCliModels();
  const { pendingAttachments, syncFileParts, prepareAttachmentsForSubmit, clearAfterSubmit, draftFileParts } =
    useThreadMessageAttachmentUpload(projectId, { attachments: draft?.attachments, save: (attachments) => setDraft({ attachments }) });
  const composer = useNewThreadComposer({
    profiles,
    draft,
    setDraft,
    fallbackCliType: DEFAULT_FALLBACK_CLI_TYPE,
    rememberedCliModels,
    rememberedCliEfforts,
    rememberedCliType,
    projectAgents,
  });
  const { isSubmitting, handleSubmit } = useCreateThreadSubmit({
    profiles,
    draftState: composer.resolvedDraftState,
    projectAgents,
    prepareAttachmentsForSubmit,
    clearAfterSubmit,
    setDraft,
    rememberCliModel,
    onCreated,
  });
  const handleAttachmentsChange = useMemo(
    () => buildHandleThreadComposerAttachmentsChange({ syncFileParts, onError: (message) => toast.error(message) }),
    [syncFileParts]
  );
  const seedCount = draft?.seedCount ?? 0;
  /** Replace the composer's text, as the goal does. */
  const seed = useCallback((text: string) => setDraft({ text, composerContent: undefined, seedCount: seedCount + 1 }), [seedCount, setDraft]);

  const state = composer.resolvedDraftState;
  const disabled = isSubmitting || isLoading || !state.profileId;
  const composerProps: ComponentProps<typeof ThreadComposer> = {
    organizationId,
    projectId,
    onSubmit: async (message) => {
      await handleSubmit(message);
    },
    draftScopeKey: SETUP_DRAFT_KEY,
    seedKey: composer.composerSeedKey,
    initialInput: state.text,
    initialAttachments: draftFileParts,
    initialComposerContent: draft?.composerContent,
    onInputChange: (text) => {
      composer.handleTextChange(text);
      onInputChange(text);
    },
    onComposerContentChange: (composerContent) => setDraft({ composerContent }),
    onAttachmentsChange: handleAttachmentsChange,
    pendingAttachments,
    textareaDisabled: disabled,
    submitDisabled: disabled,
    isSubmitting,
    containerClassName: "p-3",
    contentClassName: "max-w-none",
    selectorsProps: {
      profiles,
      profileId: state.profileId,
      pathId: state.pathId,
      cliType: state.cliType,
      mode: state.mode,
      cliModel: state.cliModel,
      cliEffort: state.cliEffort,
      baseRef: state.baseRef,
      onBaseRefChange: composer.handleBaseRefChange,
      onPathChange: composer.handleWorkingDirectoryChange,
      onCliTypeChange: composer.handleCliTypeChange,
      onCliModelChange: composer.handleCliModelChange,
      onCliEffortChange: composer.handleCliEffortChange,
      onModeChange: composer.handleModeChange,
      projectAgents: projectAgents ?? [],
      projectAgentId: state.projectAgentId,
      onProjectAgentChange: composer.handleProjectAgentChange,
    },
  };

  return {
    state,
    text: draft?.text,
    seed,
    isSubmitting,
    /** Sends a message from outside the composer (the left button, or below `lg` where there is no composer). */
    send: (text: string) => handleSubmit({ text, files: [] }),
    setCliType: composer.handleCliTypeChange,
    setWorkingDirectory: composer.handleWorkingDirectoryChange,
    composerProps,
  };
}
