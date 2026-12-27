"use client";

import { useRef, useState, type ReactElement } from "react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { showConvexErrorToast } from "@/lib/errors";
import { SetupDialog, SetupStatusDialog } from "./setup-dialog";

export type OfferedEnvironment = FunctionReturnType<typeof api.cli.setupRequests.listOffered>["environments"][number];

export type EnvironmentSetup = {
  projectName: string;
  /** Offered environments not yet set up here. */
  environments: OfferedEnvironment[];
  isLoading: boolean;
  /** Opens the Set up popup; with a failed request, prefilled with its values (Retry). Focus returns to `returnFocus` on close. */
  startSetup: (environment: OfferedEnvironment, returnFocus?: () => HTMLElement | null | undefined, onSubmitted?: () => void) => void;
  /** Starts a setup, or opens the state of one that is running or failed. */
  selectFromMenu: (environment: OfferedEnvironment, returnFocus: () => HTMLElement | null | undefined) => void;
  /** The environment whose setup was submitted here, until `settle` clears it or the setup fails or is canceled. */
  awaiting: Id<"environments"> | null;
  /** Await a setup already pending, submitted before this composer opened. */
  waitFor: (environmentId: Id<"environments">) => void;
  settle: () => void;
  /** Cancel a pending setup, with an Undo toast, or dismiss a failed one. */
  discard: (environment: OfferedEnvironment) => void;
  /** The Set up popup is open. */
  dialogOpen: boolean;
  /** Mount once, outside any menu that closes. */
  dialog: ReactElement;
};

/**
 * The caller's environments offered but not set up in this project, and the Set up popup.
 * Spec: docs/specs/cli-user-environments.md#first-use-in-a-project
 */
export function useEnvironmentSetup(projectId: Id<"projects"> | undefined): EnvironmentSetup {
  const offered = useQuery(api.cli.setupRequests.listOffered, projectId ? { projectId } : "skip");
  const remove = useMutation(api.cli.setupRequests.remove);
  const create = useMutation(api.cli.setupRequests.create);
  const createTeam = useMutation(api.cli.setupRequests.createTeam);
  const createManaged = useMutation(api.cli.setupRequests.createManaged);
  const [editing, setEditing] = useState<OfferedEnvironment | null>(null);
  // Outlives `editing`: the dialog restores focus after onClose has cleared it.
  const returnFocus = useRef<(() => HTMLElement | null | undefined) | undefined>(undefined);
  const afterSubmit = useRef<(() => void) | undefined>(undefined);
  const [awaiting, setAwaiting] = useState<{ environmentId: Id<"environments">; seenPending: boolean } | null>(null);
  const environments = offered?.environments ?? [];
  // A failed or canceled setup no longer selects its machine if it registers later another way. Canceled:
  // still offered, with no request, after its pending one was seen; success instead drops it from the list.
  const current = awaiting && environments.find((environment) => environment._id === awaiting.environmentId);
  if (awaiting && current) {
    if (current.request?.status === "failed" || (awaiting.seenPending && !current.request)) setAwaiting(null);
    else if (!awaiting.seenPending && current.request?.status === "pending") setAwaiting({ ...awaiting, seenPending: true });
  }

  // The popup that follows a request: any setup still running, and a team workspace's failure, which has no form.
  const follows = editing?.request && (editing.scope === "team" || editing.request.status === "pending");
  const followed = follows ? environments.find((environment) => environment.request?._id === editing.request?._id) : undefined;
  if (follows && !followed) setEditing(null);
  const status = followed && setupStatus(followed);

  const startSetup: EnvironmentSetup["startSetup"] = (environment, target, onSubmitted) => {
    // A team environment's workspace needs no choices: first use and Retry start it at once (cli-team-environments.md).
    if (environment.scope === "team") {
      if (!projectId) return;
      createTeam({ environmentId: environment._id, projectId }).then(
        () => setAwaiting({ environmentId: environment._id, seenPending: false }),
        (error: unknown) => showConvexErrorToast(error, "Failed to start your workspace"),
      );
      return;
    }
    returnFocus.current = target;
    afterSubmit.current = onSubmitted;
    setEditing(environment);
  };

  const discard: EnvironmentSetup["discard"] = (environment) => {
    const request = environment.request;
    if (!request) return;
    // Undo brings back the selection this composer was waiting to make.
    const wasAwaiting = awaiting?.environmentId === environment._id;
    remove({ requestId: request._id }).then(() => {
      // Enter cancels a pending row, so a second Enter from habit can be undone.
      if (request.status !== "pending" || !projectId) return;
      const toastId = toast.message(`Canceled setup on ${environment.name}`, {
        duration: 5000,
        action: {
          label: "Undo",
          onClick: () => {
            toast.dismiss(toastId);
            (environment.scope === "team" ? createTeam({ environmentId: environment._id, projectId })
              : isManagedSetup(environment) ? createManaged({ environmentId: environment._id, projectId })
              : create({ environmentId: environment._id, projectId, folder: request.folder, profileKey: request.profileKey, ...(request.cloneUrl && { cloneUrl: request.cloneUrl }) })).then(
              () => { if (wasAwaiting) setAwaiting({ environmentId: environment._id, seenPending: false }); },
              (error: unknown) => showConvexErrorToast(error, "Failed to set up"),
            );
          },
        },
      });
    }, (error: unknown) => showConvexErrorToast(error, "Failed to cancel setup"));
  };

  return {
    projectName: offered?.projectName ?? "",
    environments,
    isLoading: projectId !== undefined && offered === undefined,
    selectFromMenu: (environment, target) => {
      const { request, scope } = environment;
      if (!request || (scope === "user" && request.status === "failed")) return startSetup(environment, target);
      returnFocus.current = target;
      setEditing(environment);
    },
    startSetup,
    awaiting: awaiting?.environmentId ?? null,
    waitFor: (environmentId) => setAwaiting({ environmentId, seenPending: false }),
    settle: () => setAwaiting(null),
    dialogOpen: editing !== null,
    discard,
    dialog: followed && status ? (
      <SetupStatusDialog
        title={`${followed.scope === "team" ? "Workspace" : "Setup"} on ${followed.name}`}
        status={status}
        returnFocus={() => returnFocus.current?.()}
        onClose={() => setEditing(null)}
        onRetry={() => { setEditing(null); startSetup(followed, returnFocus.current); }}
        onDiscard={() => discard(followed)}
      />
    ) : (
      <SetupDialog
        projectId={projectId}
        projectName={offered?.projectName ?? ""}
        projectAlias={offered?.projectAlias}
        environment={editing}
        returnFocus={() => returnFocus.current?.()}
        onClose={() => setEditing(null)}
        onSubmitted={(environmentId) => {
          setAwaiting({ environmentId, seenPending: false });
          afterSubmit.current?.();
        }}
      />
    ),
  };
}

/** One confirmation sets it up. A request with a folder came from the form, so its Retry and Undo keep that folder. */
export function isManagedSetup(environment: OfferedEnvironment): boolean {
  return environment.managed === true && environment.request?.folder === undefined;
}

/** The state line under an environment that is not set up yet, or null when nothing is running. */
export function setupStatus(environment: OfferedEnvironment): { text: string; failed: boolean } | null {
  const request = environment.request;
  if (!request) return null;
  if (request.status === "failed") return { text: request.error ?? "Setup failed", failed: true };
  return { text: environment.isOnline ? ROW_LABELS[environment.scope].pending : `Waiting for ${environment.name}`, failed: false };
}

/** A team environment's row: the member sees one entry and a workspace that prepares itself, never a setup step. */
const ROW_LABELS: Record<OfferedEnvironment["scope"], { action: string; pending: string; badge?: string }> = {
  user: { action: "Set up", pending: "Setting up…" },
  team: { action: "Use", pending: "Preparing your workspace…", badge: "Team" },
};

export function rowLabels(environment: OfferedEnvironment) {
  return ROW_LABELS[environment.scope];
}
