import { folderRepos, isConfiguredPath, type CliKeyUsageLimit, type CliProfilePathEntry, type EnvironmentLoadLevel } from "@/convex/lib/contracts/validators";
import type { Id } from "@/convex/_generated/dataModel";
import type { OfferedEnvironment } from "@/components/blocks/cli/environment-setup";
import type { AvailableCliInfo } from "@/lib/threads/types";

type PathEntry = {
  id: string;
  path: string;
  label: string;
  gitRemoteUrl?: string;
  kind?: CliProfilePathEntry["kind"];
  parentPathId?: string;
  branch?: string;
};

export type WorkingDirectorySelectorProfile = {
  _id: Id<"cliProfiles">;
  name: string;
  profileKey?: string;
  hostname?: string;
  isOnline: boolean;
  createdAt?: number;
  lastConnectedAt?: number;
  sessionStartedAt?: number;
  appVersion?: string;
  availableClis?: AvailableCliInfo[];
  /** Usage limits runs hit on the connection's keys (OS-2974). */
  keyUsageLimits?: readonly CliKeyUsageLimit[];
  environmentId?: Id<"environments">;
  /** Names the profile's machine in place of its own name. */
  environment?: { name: string; mode: "shared" | "isolated"; scope?: "user" | "team"; isOnline?: boolean; loadLevel?: EnvironmentLoadLevel };
  paths: PathEntry[];
};

/** One row of the menu: a folder or repository on one machine. Spec: docs/specs/cli-thread-context-selectors.md#one-row-per-place */
export type Place = {
  id: string;
  profile: WorkingDirectorySelectorProfile;
  entry: PathEntry;
  name: string;
  machine: string;
  /** Tells two rows apart that would otherwise read the same. */
  detail?: string;
  /** Set for a folder that stands for all the repositories in it. */
  repoCount?: number;
};

export type SetupPlace = { environment: OfferedEnvironment; machine: string; detail?: string };

/** The machine as its owner named it. A container's ID says nothing, so its profile key stands in. */
export function fullMachineName({ environment, name, profileKey }: WorkingDirectorySelectorProfile) {
  const full = environment?.name ?? name;
  return profileKey && /^[a-f0-9]{12}$/i.test(full) ? profileKey : full;
}

const shorten = (machine: string) => machine.replace(/\.(local|mynet)$/i, "");

/** Drops `.local` and `.mynet`, unless two machines would then read the same. */
function shortNames(machines: string[]) {
  return (machine: string) => {
    const short = shorten(machine);
    return machines.some((other) => other !== machine && shorten(other).toLowerCase() === short.toLowerCase()) ? machine : short;
  };
}

const segments = (path: string) => path.split(/[\\/]/).filter(Boolean);

/** The folders a place sits in; for all of a folder's repositories, that folder too. */
function containers({ entry, repoCount }: Place) {
  const all = segments(entry.path);
  return repoCount ? all : all.slice(0, -Math.max(1, entry.kind === "repo" ? segments(entry.label).length : 1));
}

/** The shortest parent path no twin shares, else the profile key: two containers can hold the same path. */
function detailOf(place: Place, places: Place[]) {
  const twins = places.filter((other) => other !== place && other.name === place.name && other.machine === place.machine).map(containers);
  if (twins.length === 0) return undefined;
  const own = containers(place);
  for (let depth = 1; depth <= own.length; depth++) {
    const tail = own.slice(-depth).join("/");
    if (twins.every((twin) => twin.slice(-depth).join("/") !== tail)) return `in ${tail}`;
  }
  return place.profile.profileKey ?? place.profile._id.slice(-5);
}

/** What a path is called on screen. */
export function pathName({ environment }: WorkingDirectorySelectorProfile, entry: PathEntry) {
  // A Space's folder is named by its profile key, so its one repository names it.
  const remote = environment?.scope === "team" && isConfiguredPath(entry) ? entry.gitRemoteUrl : undefined;
  return remote?.split(/[/:]/).at(-1)?.replace(/\.git$/, "") || entry.label;
}

/** The place a path belongs to: a worktree's repository, else the path itself. */
function placeEntry(profile: WorkingDirectorySelectorProfile, pathId: string) {
  const entry = profile.paths.find((path) => path.id === pathId);
  return (entry?.kind === "worktree" && profile.paths.find((path) => path.id === entry.parentPathId)) || entry;
}

/** A folder with repositories gives way to them, and to one row for all of them where a thread can run in the folder. */
function offeredEntries(profile: WorkingDirectorySelectorProfile): PathEntry[] {
  return profile.paths.filter(isConfiguredPath).flatMap((folder) => {
    const repos = folderRepos(profile.paths, folder.id);
    if (repos.length === 0) return [folder];
    return repos.length > 1 && profile.environment?.scope !== "team" ? [...repos, folder] : repos;
  });
}

/**
 * Every row of the menu. The selected place always has one, so a thread or draft that points at a folder no longer
 * offered still shows where it runs.
 */
export function listPlaces(
  profiles: WorkingDirectorySelectorProfile[],
  environments: OfferedEnvironment[],
  selected: { profileId: string; pathId: string }
): { places: Place[]; setups: SetupPlace[]; current: Place | undefined } {
  const full = [...profiles.map(fullMachineName), ...environments.map((environment) => environment.name)];
  const short = shortNames(full);
  const places = profiles.flatMap((profile) => {
    const entries = offeredEntries(profile);
    const own = profile._id === selected.profileId ? placeEntry(profile, selected.pathId) : undefined;
    if (own && !entries.includes(own)) entries.push(own);
    return entries.map((entry): Place => {
      const repos = isConfiguredPath(entry) ? folderRepos(profile.paths, entry.id).length : 0;
      const repoCount = repos > 1 ? repos : undefined;
      return { id: `${profile._id}:${entry.id}`, profile, entry, name: repoCount ? `All ${repoCount} repositories` : pathName(profile, entry), machine: short(fullMachineName(profile)), repoCount };
    });
  });
  for (const place of places) place.detail = detailOf(place, places);
  // A machine not set up yet has no folder or key to tell it by, so its ID does, as in Settings.
  const setups = environments.map((environment) => ({
    environment,
    machine: short(environment.name),
    detail: full.filter((name) => name === environment.name).length > 1 ? environment._id.slice(-5) : undefined,
  }));
  const profile = profiles.find(({ _id }) => _id === selected.profileId);
  const own = profile && placeEntry(profile, selected.pathId);
  return { places, setups, current: own && places.find((place) => place.profile === profile && place.entry === own) };
}

/** Whether every word of the search is in the folder, its path or its machine. */
export function matchesSearch(search: string, texts: Array<string | undefined | false>) {
  const text = texts.filter(Boolean).join(" ").toLowerCase();
  return search.toLowerCase().split(/\s+/).every((word) => text.includes(word));
}
