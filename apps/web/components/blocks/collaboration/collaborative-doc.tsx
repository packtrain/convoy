"use client";

import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery } from "convex/react";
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
import { api } from "@/convex/_generated/api";
import { PresenceFacepile } from "./presence-facepile";
import { remoteCarets, type PresentPerson } from "./remote-carets";
import { useDocPresence, type DocPresenceApi } from "./use-doc-presence";

/** A row's sync API: the prosemirror-sync functions plus `open` and presence (convex/lib/collaboration/sync.ts). */
type DocSyncApi = SyncApi & DocPresenceApi & { open: FunctionReference<"mutation", "public", { id: string }, null> };

/** What an editor needs to join the live doc: extra extensions and the content to start from. */
export type SyncedContent = { extensions: AnyExtension[]; content: JSONContent };

// Each snapshot rewrites the row's read copy, so it keeps the old 3 s autosave cadence.
const SNAPSHOT_DEBOUNCE_MS = 3000;
// The server times a session out at 2.5× this (HEARTBEAT_INTERVAL_MS in convex/lib/collaboration/sync.ts).
const HEARTBEAT_INTERVAL_MS = 30_000;
// Caret and avatar ring colors, picked by user ID. White label text stays at 4.5:1 or more on each,
// even at the read-only editor's 80% opacity.
const PERSON_COLORS = ["#b71c1c", "#92400e", "#14532d", "#1e40af", "#6b21a8", "#9d174d", "#115e59", "#3730a3"];

function personColor(userId: string) {
  let hash = 0;
  for (const char of userId) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return PERSON_COLORS[Math.abs(hash) % PERSON_COLORS.length];
}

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

type CollaborativeDocProps = {
  syncApi: DocSyncApi;
  docId: string;
  readOnly: boolean;
  loading: ReactNode;
  children: (synced: SyncedContent | null, presence: ReactNode) => ReactNode;
};

/**
 * Loads a live synced doc and hands its sync extensions to `children`, which builds the editor.
 * `children` gets null when there is no doc to join (read-only, or `open` failed); it should render the read copy read-only.
 * `presence` shows who else is in the doc, for the editor's toolbar. See docs/specs/collaborative-documents.md.
 */
export function CollaborativeDoc(props: CollaborativeDocProps) {
  // The editor's client ID names its user, so the user must be known before the editor exists.
  const viewer = useQuery(api.users.core.current);
  if (!viewer) return <>{props.loading}</>;
  return <LiveDoc {...props} userId={viewer._id} />;
}

function LiveDoc(props: CollaborativeDocProps & { userId: string }) {
  const { syncApi, docId, readOnly, loading, children, userId } = props;
  const open = useMutation(syncApi.open);
  const submitSnapshot = useMutation(syncApi.submitSnapshot);
  // `<userId>:<tab>`: steps then name their author, for remote carets (#remote-carets).
  // Not crypto.randomUUID: plain-http origins (previews, LAN installs) lack it.
  const [clientId] = useState(() => `${userId}:${Math.random().toString(36).slice(2, 10)}`);
  const sync = useTiptapSync(syncApi, docId, { snapshotDebounceMs: SNAPSHOT_DEBOUNCE_MS, onSyncError: reportSyncError, clientId });
  const [carets] = useState(() => remoteCarets(clientId));

  // The version the server was at on open: steps up to it are history and draw no caret. Same query and
  // args as the sync extension's own subscription, so it adds none; skipped once read, so versions don't re-render.
  const [historyVersion, setHistoryVersion] = useState<number>();
  const openedAtVersion = useQuery(syncApi.latestVersion, historyVersion === undefined ? { id: docId } : "skip");
  if (historyVersion === undefined && openedAtVersion !== undefined) setHistoryVersion(openedAtVersion ?? 0);
  useEffect(() => {
    if (historyVersion !== undefined) carets.setHistoryVersion(historyVersion);
  }, [carets, historyVersion]);

  const present = useDocPresence(syncApi, docId, HEARTBEAT_INTERVAL_MS);
  const others = useMemo<PresentPerson[]>(
    () => (present ?? []).filter((person) => person.userId !== userId).map((person) => ({ ...person, color: personColor(person.userId) })),
    [present, userId]
  );
  useEffect(() => carets.setPeople(others), [carets, others]);
  const presence = <PresenceFacepile people={others} />;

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
    return { extensions: [extension, snapshotOnClose(submit), carets.extension], content: initialContent as JSONContent };
  }, [carets, docId, extension, initialContent, submitSnapshot]);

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
        {children(null, presence)}
      </div>
    );
  }
  if (sync.isLoading || (!synced && !readOnly)) return <>{loading}</>;
  // Remount when a read-only viewer's missing doc appears, so the editor joins it.
  return <Fragment key={synced ? "synced" : "static"}>{children(synced, presence)}</Fragment>;
}
