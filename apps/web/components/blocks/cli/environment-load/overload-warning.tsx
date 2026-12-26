"use client";

import { useQuery } from "convex/react";
import { Gauge } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { toHttpsCloneUrl } from "@/convex/cli/lib/normalize";
import { folderRepos, isWorktreeParent, type CliProfilePathEntry, type EnvironmentLoadLevel } from "@/convex/lib/contracts/validators";

type Profile = {
  _id: Id<"cliProfiles">;
  isOnline: boolean;
  environmentId?: Id<"environments">;
  /** Empty or absent: not known. */
  availableClis?: Array<{ type: string }>;
  environment?: { name: string; loadLevel?: EnvironmentLoadLevel };
  paths: Array<{ id: string; label: string; path: string; gitRemoteUrl?: string; kind?: CliProfilePathEntry["kind"]; parentPathId?: string }>;
};

type Props = {
  projectId: Id<"projects"> | undefined;
  profiles: Profile[];
  profileId: string;
  pathId: string;
  /** The draft's runtime, which the other machine needs too. */
  cliType: string;
  onChange: (profileId: string, pathId: string) => void;
};

/** Hosts that ignore the case of a repository's path; elsewhere it may name another one. */
const CASELESS_HOSTS = new Set(["github.com", "gitlab.com", "bitbucket.org"]);

/** One text for a repository's HTTPS and SSH remotes; undefined for one that names no server. Another SSH port is another server. */
function repository(remote: string) {
  const https = toHttpsCloneUrl(remote);
  if (!https || !URL.canParse(https)) return undefined;
  const { host, pathname } = new URL(https), port = /^ssh:\/\/[^/]*(:\d+)\//i.exec(remote.trim())?.[1] ?? "";
  const path = pathname.replace(/(\.git)?\/*$/, "");
  return `${host}${port}${CASELESS_HOSTS.has(host) ? path.toLowerCase() : path}`;
}

/** The same repository's checkout on another environment; for a plain folder, the only folder there. */
function matchingPath({ paths }: Profile, from: Profile, pathId: string) {
  const selected = from.paths.find(({ id }) => id === pathId);
  const remote = selected?.gitRemoteUrl ?? (selected?.kind === "worktree" ? from.paths.find(({ id }) => id === selected.parentPathId)?.gitRemoteUrl : undefined);
  if (remote) {
    const wanted = repository(remote);
    return wanted ? paths.find((path) => path.gitRemoteUrl && isWorktreeParent(paths, path) && repository(path.gitRemoteUrl) === wanted) : undefined;
  }
  const isFolder = selected?.kind === undefined && folderRepos(from.paths, pathId).length === 0;
  return isFolder && paths.length === 1 && !paths[0].gitRemoteUrl ? paths[0] : undefined;
}

/** Only while the selected environment is overloaded; mounted where it can still change. Spec: docs/specs/cli-environment-load.md#overload-warning */
export function OverloadWarning(props: Props) {
  const selected = props.profiles.find((profile) => profile._id === props.profileId);
  // The machine's level, which it has only while online; the member's own worker may be down.
  if (selected?.environment?.loadLevel !== "overloaded") return null;
  return <Warning {...props} selected={selected} name={selected.environment.name} />;
}

function Warning({ projectId, profiles, pathId, cliType, onChange, selected, name }: Props & { selected: Profile; name: string }) {
  // The working-directory menu holds the same subscription, so this adds none.
  const offered = useQuery(api.cli.setupRequests.listOffered, projectId ? { projectId } : "skip");
  const ready = profiles.flatMap((profile) => {
    if (!profile.isOnline || !profile.environment || profile.environmentId === selected.environmentId) return [];
    if (profile.availableClis?.length && !profile.availableClis.some(({ type }) => type === cliType)) return [];
    const match = matchingPath(profile, selected, pathId);
    return [{ name: profile.environment.name, level: profile.environment.loadLevel, use: match && (() => onChange(profile._id, match.id)) }];
  });
  const notSetUp = (offered?.environments ?? []).flatMap((environment) =>
    environment.isOnline && !environment.request ? [{ name: environment.name, level: environment.loadLevel, use: undefined }] : []);
  // One that isn't measured is no evidence of a calmer machine.
  const candidates = [...ready, ...notSetUp];
  const calmer = candidates.find(({ level }) => level === "calm") ?? candidates.find(({ level }) => level === "busy");

  return (
    <div role="status" className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-sm text-warning-foreground">
      <Gauge aria-hidden="true" className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 basis-60">
        {name} is overloaded. New runs may be slow or fail.
        {calmer && !calmer.use && ` ${calmer.name} is less loaded. Pick it in the environment menu to use it here.`}
      </span>
      {calmer?.use && <Button type="button" variant="outline" size="sm" className="max-w-full cursor-pointer text-foreground" onClick={calmer.use}><span className="truncate">Use {calmer.name}</span></Button>}
    </div>
  );
}
