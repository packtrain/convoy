import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";
import { isConfiguredPath } from "@/convex/lib/contracts/validators";
import { getCliLoginCommand, isCliSelectable, isCliSignedOut, type CliTypeSlug } from "@/lib/cli-runtime-ui/registry";
import type { DevSettingId } from "@/lib/dev-mode/constants";
import { SETUP_CLI_TYPES } from "./first-thread";

type Profile = FunctionReturnType<typeof api.cli.profiles.listByProject>[number];

/** An online profile's folder: where the first thread can run (docs/specs/onboarding.md#connect-your-machine). */
export type SetupTarget = {
  key: string;
  profileId: Profile["_id"];
  pathId: string;
  machine: string;
  /** The host when it differs from `machine`, to tell same-named machines apart. */
  host: string | undefined;
  folder: string;
  availableClis: Profile["availableClis"];
};

export type SetupAgent = { type: CliTypeSlug; loginCommand: string | undefined; signedOut: boolean };

export function listSetupTargets(profiles: Profile[]): SetupTarget[] {
  return profiles
    .filter((profile) => profile.isOnline)
    .flatMap((profile) =>
      profile.paths.filter(isConfiguredPath).map((path) => ({
        // The connection is part of the key: another host taking over the profile is a new target.
        key: `${profile._id}:${path.id}:${profile.hostname ?? ""}:${profile.sessionStartedAt ?? ""}`,
        profileId: profile._id,
        pathId: path.id,
        machine: profile.environment?.name ?? profile.name,
        host: profile.hostname && profile.hostname !== (profile.environment?.name ?? profile.name) ? profile.hostname : undefined,
        folder: path.path,
        availableClis: profile.availableClis,
      }))
    );
}

/** The target's coding agents the setup thread accepts, in selector order; `devSettings` gate as in the selector. */
export function listSetupAgents(target: SetupTarget, devSettings?: Partial<Record<DevSettingId, boolean>>): SetupAgent[] {
  return SETUP_CLI_TYPES.flatMap((type) => {
    const runtime = target.availableClis.find((cli) => cli.type === type);
    if (!runtime || !isCliSelectable(type, devSettings)) return [];
    return [{ type, loginCommand: getCliLoginCommand(runtime), signedOut: isCliSignedOut(runtime) }];
  });
}

/** The chosen option while it is still offered, else the only one. */
export function pickOption<T>(options: T[], isChosen: (option: T) => boolean): T | undefined {
  return options.find(isChosen) ?? (options.length === 1 ? options[0] : undefined);
}
