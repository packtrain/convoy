"use client";

import { useMemo } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { hydrateAvailableClis } from "@/convex/lib/contracts/validators";

/**
 * The project's profiles, plus their model catalogs under `withModelCatalogs` — a
 * second subscription, so callers with no model picker opt out and pay nothing
 * (OS-1721). See `docs/specs/cli-thread-model-selection.md`.
 */
export function useCliProfiles(
  projectId: Id<"projects"> | undefined,
  options?: { withModelCatalogs?: boolean }
) {
  const profiles = useQuery(
    api.cli.profiles.listByProject,
    projectId ? { projectId } : "skip"
  );

  const catalogs = useQuery(
    api.cli.profiles.listRuntimeCatalogs,
    options?.withModelCatalogs === true && projectId ? { projectId } : "skip"
  );

  // Hold profiles until their catalogs land, or a stored model flashes as its raw slug.
  const loadedProfiles = options?.withModelCatalogs === true && catalogs === undefined ? undefined : profiles;

  const hydratedProfiles = useMemo(() => {
    if (!catalogs?.length || !profiles) {
      return profiles ?? [];
    }
    return profiles.map((profile) => ({
      ...profile,
      availableClis: hydrateAvailableClis(profile.availableClis, catalogs, profile._id),
    }));
  }, [profiles, catalogs]);

  return {
    profiles: loadedProfiles ? hydratedProfiles : [],
    isLoading: loadedProfiles === undefined,
    hasProfiles: (loadedProfiles?.length ?? 0) > 0,
  };
}

/**
 * Whether a composer opens with no profile, because sending from it can set up a computer Convoy Desktop connected
 * (docs/specs/cli-user-environments.md#managed-setup). Reads only while `enabled`.
 */
export function useManagedComputerOffered(projectId: Id<"projects"> | undefined, enabled: boolean) {
  const offered = useQuery(api.cli.setupRequests.listOffered, projectId && enabled ? { projectId } : "skip");
  return { isLoading: enabled && offered === undefined, offered: offered?.environments.some((environment) => environment.managed) ?? false };
}

/**
 * Whether a thread started now has a machine to run on: an online profile, or an online team environment whose
 * workspace starts on first use (cli-team-environments.md). The second read runs only while no profile is online.
 */
export function useOnlineThreadTarget(projectId: Id<"projects"> | undefined) {
  const { profiles, isLoading } = useCliProfiles(projectId);
  const profileOnline = profiles.some((profile) => profile.isOnline);
  const offered = useQuery(
    api.cli.setupRequests.listOffered,
    projectId && !isLoading && !profileOnline ? { projectId } : "skip"
  );
  const teamOnline = offered?.environments.some((environment) => environment.scope === "team" && environment.isOnline) ?? false;
  return { isLoading: projectId !== undefined && (isLoading || (!profileOnline && offered === undefined)), online: profileOnline || teamOnline };
}
