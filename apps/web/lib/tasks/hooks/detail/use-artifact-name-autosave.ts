"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Id } from "@/convex/_generated/dataModel";

export const AUTO_SAVE_DELAY_MS = 800;
export const UNTITLED_ARTIFACT_NAME = "Untitled";

export type ArtifactSaveState = "idle" | "saving" | "saved" | "error";

export interface UseArtifactNameAutosaveArgs {
  artifact: { _id: Id<"taskArtifacts">; name: string };
  onUpdateArtifact: (args: { artifactId: Id<"taskArtifacts">; name: string }) => Promise<void>;
  disabled: boolean;
}

/**
 * Debounced autosave of the artifact name; content saves through the live doc
 * (docs/specs/task-artifacts.md#live-editing). Consumers remount
 * (`key={artifact._id}`) when the artifact changes: the name is captured on mount.
 */
export function useArtifactNameAutosave({
  artifact,
  onUpdateArtifact,
  disabled,
}: UseArtifactNameAutosaveArgs) {
  const [nameInputValue, setNameInputValue] = useState(
    artifact.name === UNTITLED_ARTIFACT_NAME ? "" : artifact.name
  );
  const [saveState, setSaveState] = useState<ArtifactSaveState>("idle");
  const normalizedName = nameInputValue.trim() || UNTITLED_ARTIFACT_NAME;
  const isMountedRef = useRef(true);
  const lastSavedRef = useRef(artifact.name);
  const latestDraftRef = useRef(normalizedName);
  const inFlightSaveRef = useRef<Promise<void> | null>(null);
  const onUpdateArtifactRef = useRef(onUpdateArtifact);
  const disabledRef = useRef(disabled);

  onUpdateArtifactRef.current = onUpdateArtifact;
  disabledRef.current = disabled;

  useEffect(() => {
    latestDraftRef.current = normalizedName;
  }, [normalizedName]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Clears a pending "saving" indicator when a scheduled save turns out to be a
  // no-op (e.g. the draft was reverted to the last saved value); leaves
  // "saved"/"error"/"idle" untouched. Functional update keeps saveState out of
  // the effect/callback deps so it can't re-trigger the autosave effect.
  const resolveStaleSaving = useCallback(() => {
    if (isMountedRef.current) {
      setSaveState((current) => (current === "saving" ? "idle" : current));
    }
  }, []);

  const saveDraft = useCallback(
    async (updateSaveState: boolean) => {
      if (latestDraftRef.current === lastSavedRef.current) {
        if (updateSaveState) {
          resolveStaleSaving();
        }
        return;
      }

      if (inFlightSaveRef.current) {
        // The finished save may already have started the next one; wait for whatever is in flight.
        while (inFlightSaveRef.current) await inFlightSaveRef.current;
        if (latestDraftRef.current === lastSavedRef.current) {
          if (updateSaveState) {
            resolveStaleSaving();
          }
          return;
        }
      }

      // Turned read-only (archived) while this waited: the queued name is dropped.
      if (disabledRef.current) {
        if (updateSaveState) resolveStaleSaving();
        return;
      }

      let didSaveComplete = false;
      const savePromise = (async () => {
        if (updateSaveState && isMountedRef.current) {
          setSaveState("saving");
        }
        try {
          const draftToSave = latestDraftRef.current;
          await onUpdateArtifactRef.current({ artifactId: artifact._id, name: draftToSave });
          lastSavedRef.current = draftToSave;
          didSaveComplete = true;
          if (updateSaveState && isMountedRef.current) {
            setSaveState(latestDraftRef.current === draftToSave ? "saved" : "saving");
          }
        } catch {
          if (updateSaveState && isMountedRef.current) {
            setSaveState("error");
          }
        }
      })();

      inFlightSaveRef.current = savePromise;
      try {
        await savePromise;
      } finally {
        if (inFlightSaveRef.current === savePromise) {
          inFlightSaveRef.current = null;
        }
      }

      if (didSaveComplete && latestDraftRef.current !== lastSavedRef.current) {
        await saveDraft(updateSaveState);
      }
    },
    [artifact._id, resolveStaleSaving]
  );

  useEffect(() => {
    if (disabled) {
      return;
    }

    if (lastSavedRef.current === normalizedName) {
      // The draft matches what's persisted (e.g. reverted edit): clear any
      // pending "saving" indicator instead of leaving it stuck.
      resolveStaleSaving();
      return;
    }

    setSaveState((current) => (current === "saving" ? current : "idle"));

    const timer = setTimeout(() => {
      void saveDraft(true);
    }, AUTO_SAVE_DELAY_MS);

    return () => {
      clearTimeout(timer);
    };
  }, [normalizedName, disabled, saveDraft, resolveStaleSaving]);

  useEffect(() => {
    return () => {
      if (!disabledRef.current) {
        void saveDraft(false);
      }
    };
  }, [saveDraft]);

  useEffect(() => {
    if (saveState !== "saved") {
      return;
    }

    const timer = setTimeout(() => {
      setSaveState("idle");
    }, 1200);

    return () => clearTimeout(timer);
  }, [saveState]);

  const saveStatusText =
    saveState === "saving"
      ? "Saving..."
      : saveState === "saved"
        ? "Saved"
        : saveState === "error"
          ? "Autosave failed"
          : " ";

  return {
    nameInputValue,
    setNameInputValue,
    saveState,
    saveStatusText,
  };
}
