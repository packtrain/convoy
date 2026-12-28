"use client";

import type { CliProfilePathEntry } from "@/convex/lib/contracts/validators";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildProjectAgentDraftPatch,
  defaultWorkingDirectory,
  isBareFolder,
  resolveNewThreadDraftState,
  type ThreadProjectAgentOption,
} from "@/lib/threads/draft-flow";
import { getDefaultCliEffort, getDefaultCliModel, getDefaultMode, type CliModel, type CliTypeSlug } from "@/lib/cli-runtime-ui/registry";
import type { ResolvedAgentContext } from "@/lib/threads/preselection";
import type { ThreadComposerDraft, ThreadDraftPatch } from "@/lib/threads/draft-storage";
import type { AvailableCliInfo } from "@/lib/threads/types";
import type { RememberedNewThreadCliEfforts, RememberedNewThreadCliModels } from "@/lib/threads/remembered-new-thread-cli-models";
import type { BaseRefSelection } from "@/lib/threads/base-ref-selection";

interface NewThreadComposerProfile {
  _id: string;
  isOnline: boolean;
  availableClis?: AvailableCliInfo[];
  environment?: { scope?: "user" | "team" };
  paths: Array<{ id: string; kind?: CliProfilePathEntry["kind"]; parentPathId?: string; gitRemoteUrl?: string }>;
}

interface UseNewThreadComposerParams {
  profiles: NewThreadComposerProfile[];
  draft: ThreadComposerDraft | undefined;
  setDraft: (patch: ThreadDraftPatch) => void;
  preselection?: ResolvedAgentContext | null;
  fallbackCliType: CliTypeSlug;
  rememberedCliModels?: RememberedNewThreadCliModels;
  rememberedCliEfforts?: RememberedNewThreadCliEfforts;
  rememberedCliType?: CliTypeSlug;
  backfillEnabled?: boolean;
  /** Active Project agents offered by the composer's Agent pill (OS-1138). */
  projectAgents?: ThreadProjectAgentOption[];
}

const EMPTY_PROJECT_AGENTS: ThreadProjectAgentOption[] = [];

export function useNewThreadComposer({
  profiles,
  draft,
  setDraft,
  preselection = null,
  fallbackCliType,
  rememberedCliModels = {},
  rememberedCliEfforts = {},
  rememberedCliType,
  backfillEnabled = true,
  projectAgents = EMPTY_PROJECT_AGENTS,
}: UseNewThreadComposerParams) {
  const { profileId: fallbackProfileId, pathId: fallbackPathId } = defaultWorkingDirectory(profiles, draft?.pathId ? undefined : draft?.profileId);

  const resolvedDraftState = useMemo(
    () =>
      resolveNewThreadDraftState({
        profiles,
        draft,
        preselection,
        fallbackCliType,
        fallbackProfileId,
        fallbackPathId,
        rememberedCliModels,
        rememberedCliEfforts,
        rememberedCliType,
        projectAgents,
      }),
    [draft, fallbackCliType, fallbackPathId, fallbackProfileId, projectAgents, rememberedCliEfforts, rememberedCliModels, rememberedCliType, preselection, profiles]
  );

  useEffect(() => {
    if (!backfillEnabled || profiles.length === 0) {
      return;
    }

    const { profileId, pathId } = resolvedDraftState;
    const paths = profiles.find((profile) => profile._id === profileId)?.paths ?? [];
    const isPicked = pathId === draft?.pathId || pathId === preselection?.pathId;
    // A default is saved only once settled, so a new machine's folder gives way to its repositories.
    const savedPathId = pathId && (isPicked || !isBareFolder(paths, pathId)) ? pathId : undefined;

    // Runtime, model and effort are not backfilled: an untouched composer follows the
    // last-used selection. A model or effort pick pins the runtime it was made in.
    const pinsCliType = !draft?.cliType && (draft?.cliModel !== undefined || draft?.cliEffort !== undefined);
    const shouldBackfillDraft =
      !draft ||
      pinsCliType ||
      draft.profileId !== profileId ||
      (draft.pathId || undefined) !== savedPathId ||
      !draft.attachments;

    if (!shouldBackfillDraft) {
      return;
    }

    setDraft({
      text: draft?.text ?? "",
      ...(pinsCliType ? { cliType: resolvedDraftState.cliType } : {}),
      profileId,
      pathId: savedPathId,
      attachments: draft?.attachments ?? { pending: false },
    });
  }, [
    backfillEnabled,
    draft,
    preselection?.pathId,
    profiles,
    resolvedDraftState,
    setDraft,
  ]);

  const handleTextChange = useCallback(
    (value: string) => {
      setDraft({ text: value });
    },
    [setDraft]
  );

  const handleWorkingDirectoryChange = useCallback(
    (profileId: string, pathId: string) => {
      // Base-ref selections are scoped to a working directory.
      setDraft({ profileId, pathId, baseRef: undefined });
    },
    [setDraft]
  );

  const handleBaseRefChange = useCallback(
    (baseRef: BaseRefSelection | undefined) => {
      setDraft({ baseRef });
    },
    [setDraft]
  );

  // Picks made while the draft's runtime isn't offered here belong to the runtime shown. One click can patch several
  // fields before the next render, so only its first patch replaces the draft's selection.
  const replacedDraft = useRef<ThreadComposerDraft | undefined>(undefined);
  const setSelection = useCallback(
    (patch: ThreadDraftPatch) => {
      const { cliType, mode, cliModel, cliEffort } = resolvedDraftState;
      const replaces = draft?.cliType !== undefined && draft.cliType !== cliType && replacedDraft.current !== draft;
      replacedDraft.current = draft;
      setDraft(replaces ? { cliType, mode, cliModel, cliEffort, ...patch } : patch);
    },
    [draft, resolvedDraftState, setDraft]
  );

  const handleCliTypeChange = useCallback(
    (cliType: CliTypeSlug) => {
      setSelection({
        cliType,
        mode: getDefaultMode(cliType),
        cliModel: getDefaultCliModel(cliType),
        cliEffort: getDefaultCliEffort(cliType),
      });
    },
    [setSelection]
  );

  const handleModeChange = useCallback(
    (mode: string) => {
      setSelection({ mode });
    },
    [setSelection]
  );

  const handleCliModelChange = useCallback(
    (cliModel: CliModel) => {
      setSelection({ cliModel });
    },
    [setSelection]
  );

  const handleCliEffortChange = useCallback(
    (cliEffort: string) => {
      setSelection({ cliEffort });
    },
    [setSelection]
  );

  // Bumped when an agent selection seeds the automation prompt into the
  // draft: the tiptap editor only reads draft content on mount, so callers
  // fold this into the composer's draftScopeKey to remount it with the seed.
  const [agentSeedKey, setAgentSeedKey] = useState(0);
  // The draft's own seed count rides along: the artifact-comments handoff can
  // seed while this composer is mounted (OS-1716).
  const composerSeedKey = `${agentSeedKey}-seed:${draft?.seedCount ?? 0}`;

  const handleProjectAgentChange = useCallback(
    (projectAgentId: string | undefined) => {
      // Agents with an enabled automation config also default the other pills and seed the prompt
      // into an empty composer (or over the previous agent's unedited seed); each stays
      // overridable afterwards. Leaving an agent reverts its unedited seeds.
      const patch = buildProjectAgentDraftPatch(projectAgentId, projectAgents, draft);
      setDraft(patch);
      if (Object.prototype.hasOwnProperty.call(patch, "text")) {
        setAgentSeedKey((key) => key + 1);
      }
    },
    [draft, projectAgents, setDraft]
  );

  return {
    resolvedDraftState,
    composerSeedKey,
    handleTextChange,
    handleWorkingDirectoryChange,
    handleBaseRefChange,
    handleCliTypeChange,
    handleModeChange,
    handleCliModelChange,
    handleCliEffortChange,
    handleProjectAgentChange,
  };
}
