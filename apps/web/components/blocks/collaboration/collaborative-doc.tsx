"use client";

import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useMutation } from "convex/react";
import type { FunctionReference } from "convex/server";
import { Extension, type AnyExtension, type JSONContent } from "@tiptap/core";
import { skipTrailingNodeMeta } from "@tiptap/extensions";
import { useTiptapSync } from "@convex-dev/prosemirror-sync/tiptap";
import type { SyncApi } from "@convex-dev/prosemirror-sync";
import { getVersion, sendableSteps } from "prosemirror-collab";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/toast";
import { getMutationErrorMessage } from "@/lib/errors";

/** A row's sync API: the prosemirror-sync functions plus `open` (convex/lib/collaboration/sync.ts). */
type DocSyncApi = SyncApi & { open: FunctionReference<"mutation", "public", { id: string }, null> };

/** What an editor needs to join the live doc: extra extensions and the content to start from. */
export type SyncedContent = { extensions: AnyExtension[]; content: JSONContent };

// Each snapshot rewrites the row's read copy, so it keeps the old 3 s autosave cadence.
const SNAPSHOT_DEBOUNCE_MS = 3000;

// One toast id: the library reports a failure on every edit while the server keeps rejecting them.
function reportSyncError(error: unknown) {
  toast.error("Couldn't sync your edits", {
    id: "collaborative-doc-sync",
    description: getMutationErrorMessage(error, "Reload to see the latest version."),
    action: { label: "Reload", onClick: () => window.location.reload() },
  });
}

/**
 * The library drops a pending snapshot when the editor closes. This sends it, so the read copy keeps
 * the last edits, if this editor changed the doc and has no unconfirmed steps (the library flushes those).
 */
export function snapshotOnClose(submit: (version: number, content: string) => void) {
  let changed = false;
  return Extension.create({
    name: "collaborativeDocSnapshotOnClose",
    dispatchTransaction({ transaction, next }) {
      if (!transaction.docChanged || transaction.getMeta("rebased") !== undefined) {
        transaction.setMeta(skipTrailingNodeMeta, true);
      }
      next(transaction);
    },
    onUpdate() {
      // Only a local change leaves sendable steps; remote steps don't count as this editor's edit.
      if (sendableSteps(this.editor.state)) changed = true;
    },
    onDestroy() {
      const state = this.editor.state;
      if (changed && !sendableSteps(state)) submit(getVersion(state), JSON.stringify(state.doc.toJSON()));
    },
  });
}

/**
 * Loads a live synced doc and hands its sync extensions to `children`, which builds the editor.
 * `children` gets null when there is no doc to join (read-only, or `open` failed); it should render the read copy read-only.
 * See docs/specs/collaborative-documents.md.
 */
export function CollaborativeDoc(props: {
  syncApi: DocSyncApi;
  docId: string;
  readOnly: boolean;
  loading: ReactNode;
  children: (synced: SyncedContent | null) => ReactNode;
}) {
  const { syncApi, docId, readOnly, loading, children } = props;
  const open = useMutation(syncApi.open);
  const submitSnapshot = useMutation(syncApi.submitSnapshot);
  const sync = useTiptapSync(syncApi, docId, { snapshotDebounceMs: SNAPSHOT_DEBOUNCE_MS, onSyncError: reportSyncError });

  const [openFailed, setOpenFailed] = useState(false);
  // Creates a missing doc, and catches up a snapshot the last editor never sent.
  const openDoc = useCallback(() => {
    open({ id: docId }).catch(() => setOpenFailed(true));
  }, [docId, open]);
  useEffect(() => {
    if (!readOnly) openDoc();
  }, [openDoc, readOnly]);

  const { extension, initialContent } = sync;
  const synced = useMemo<SyncedContent | null>(() => {
    if (!extension || !initialContent) return null;
    const submit = (version: number, content: string) =>
      void submitSnapshot({ id: docId, version, content }).catch(() => undefined);
    return { extensions: [extension, snapshotOnClose(submit)], content: initialContent as JSONContent };
  }, [docId, extension, initialContent, submitSnapshot]);

  if (openFailed && !synced && !readOnly) {
    return (
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-3 rounded-md border px-3 py-2 text-sm text-destructive">
          <span role="alert" className="flex-1">
            Couldn&apos;t start live editing.
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setOpenFailed(false);
              openDoc();
            }}
          >
            <RotateCcw />
            Retry
          </Button>
        </div>
        {children(null)}
      </div>
    );
  }
  if (sync.isLoading || (!synced && !readOnly)) return <>{loading}</>;
  // Remount when a read-only viewer's missing doc appears, so the editor joins it.
  return <Fragment key={synced ? "synced" : "static"}>{children(synced)}</Fragment>;
}
