"use client";

import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent } from "react";
import dynamic from "next/dynamic";
import { ChevronDown, ChevronRight, CircleAlert, Clock, Loader2, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MiddleTruncate } from "@/components/ui/middle-truncate";
import {
  ModelSelectorDropdown,
  ModelSelectorDropdownContent,
  ModelSelectorDropdownEmpty,
  ModelSelectorDropdownGroup,
  ModelSelectorDropdownInput,
  ModelSelectorDropdownItem,
  ModelSelectorDropdownList,
  ModelSelectorDropdownTrigger,
} from "@/components/ai-elements/model-selector-dropdown";
import { ProfileHoverCard } from "@/components/blocks/cli/profiles/profile-hover-card";
import { toProfileDetails } from "@/components/blocks/cli/profiles/profile-details";
import type { UserSettingsSectionId } from "@/components/blocks/user/settings";
import { defaultPathId, isBareFolder, needsRepository } from "@/lib/threads/draft-flow";
import { cn } from "@/lib/utils";
import type { Id } from "@/convex/_generated/dataModel";
import { EnvironmentDot, useRunningThreads } from "@/components/blocks/cli/environment-load";
import { SetupRow, useEnvironmentSetup, useManagedSend, type ManagedSend } from "@/components/blocks/cli/environment-setup";
import { fullMachineName, listPlaces, matchesSearch, pathName, type Place, type SetupPlace, type WorkingDirectorySelectorProfile } from "./places";
import { loadSection, LONG_NAME, PlaceRow } from "./place-row";

// Settings reaches the composer through its own sections, so a static import would be a cycle.
const UserSettingsDialog = dynamic(() => import("@/components/blocks/user/settings").then((settings) => settings.UserSettingsDialog), { ssr: false });

interface WorkingDirectorySelectorProps {
  profiles: WorkingDirectorySelectorProfile[];
  profileId: string;
  pathId: string;
  onChange: (profileId: string, pathId: string) => void;
  disabled?: boolean;
  /** Offers the caller's environments not yet set up here (cli-user-environments.md#first-use-in-a-project). */
  projectId?: Id<"projects">;
  /** Holds a message until the computer it was sent to is set up (cli-user-environments.md#managed-setup). */
  managedSend?: ManagedSend;
  /** Called instead of opening the menu when there is nothing to pick (cli-no-profiles-onboarding.md#task-thread-composer). */
  onSetUp?: () => void;
}

/** Keys the search leaves to the browser: Tab, which the menu swallows, reaches Manage machines. */
function keepTab(event: KeyboardEvent) {
  if (event.key === "Tab") event.stopPropagation();
}

const ARROW_KEYS = ["ArrowDown", "ArrowUp", "Home", "End"];

export function WorkingDirectorySelector({
  profiles,
  profileId,
  pathId,
  onChange,
  disabled = false,
  projectId,
  managedSend,
  onSetUp,
}: WorkingDirectorySelectorProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [byKeyboard, setByKeyboard] = useState(false);
  // The user's choice since the menu opened; until then Offline opens only when it has to.
  const [offlineOpen, setOfflineOpen] = useState<boolean | null>(null);
  const [settingsSection, setSettingsSection] = useState<UserSettingsSectionId | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const offlineRef = useRef<HTMLDivElement | null>(null);
  // Picked on open: Radix would flip the menu as a search shrinks and regrows the list.
  const [menuSide, setMenuSide] = useState<"top" | "bottom">("bottom");
  // After the menu closes, the details card waits for the pointer to move off the trigger or focus to move on.
  const [cardSuppressed, setCardSuppressed] = useState(false);
  useEffect(() => {
    if (!cardSuppressed) return;
    // pointermove, not pointerleave: the relabelled trigger re-lays out under a still pointer, firing leave and enter.
    const handlePointerMove = (event: PointerEvent) => {
      if (!(event.target instanceof Node && triggerRef.current?.contains(event.target))) setCardSuppressed(false);
    };
    document.addEventListener("pointermove", handlePointerMove);
    return () => document.removeEventListener("pointermove", handlePointerMove);
  }, [cardSuppressed]);
  const setup = useEnvironmentSetup(disabled ? undefined : projectId);
  const running = useRunningThreads(projectId, open);

  // A setup submitted here selects its machine once it registers, and its repository once that is reported.
  const setUpProfile = setup.awaiting ? profiles.find((profile) => profile.environmentId === setup.awaiting && profile.paths.length > 0) : undefined;
  const setUpProfileId = setUpProfile?._id;
  const setUpPathId = setUpProfile && defaultPathId(setUpProfile);
  const selectSetUp = useEffectEvent((newProfileId: Id<"cliProfiles">, newPathId: string) => {
    if (setUpProfile && !isBareFolder(setUpProfile.paths, newPathId)) setup.settle();
    onChange(newProfileId, newPathId);
  });
  useEffect(() => {
    if (!disabled && setUpProfileId && setUpPathId !== undefined) selectSetUp(setUpProfileId, setUpPathId);
  }, [disabled, setUpProfileId, setUpPathId]);

  const { places, setups, current } = listPlaces(profiles, setup.environments, { profileId, pathId });
  const currentProfile = profiles.find((profile) => profile._id === profileId);
  // Focus comes back to the trigger; that must not pop its card over the composer.
  const focusTrigger = () => {
    setCardSuppressed(true);
    return triggerRef.current;
  };
  const asksRepository = currentProfile !== undefined && needsRepository(currentProfile, pathId);
  const managed = useManagedSend(setup, {
    selected: currentProfile && (current || asksRepository) ? currentProfile : null,
    composer: managedSend,
    returnFocus: focusTrigger,
    onSend: () => { if (asksRepository) openMenu(); },
  });
  // A computer Convoy Desktop connected is set up from its own row.
  const setUpInstead = managed.trigger ? undefined : onSetUp;
  const level = currentProfile?.environment?.loadLevel;
  const triggerTitle = managed.trigger?.text ?? describeSelection(currentProfile, pathId);
  const name = current ? [current.name, current.detail].filter(Boolean).join(" ") : placeholder(currentProfile, pathId);
  // Without a selected folder, the profile's machine still says where the thread would run.
  const machine = current?.machine ?? (currentProfile && fullMachineName(currentProfile));

  const openMenu = () => {
    if (triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      setMenuSide(rect.top > window.innerHeight - rect.bottom ? "top" : "bottom");
    }
    setOfflineOpen(null);
    setOpen(true);
  };

  const closeMenu = () => {
    setOpen(false);
    setCardSuppressed(true);
    setSearch("");
    setByKeyboard(false);
  };

  const pick = (place: Place) => {
    if (disabled) return;
    managed.release();
    // The pick wins over the repositories a new machine has yet to report.
    if (setUpProfile) setup.settle();
    // Picking the checked row again must not leave the worktree a thread was going to run in.
    if (place !== current) onChange(place.profile._id, place.entry.id);
    closeMenu();
  };

  const shownPlaces = search ? places.filter(({ name: folder, machine: short, entry, profile }) =>
    matchesSearch(search, [folder, entry.path, short, fullMachineName(profile), profile.name, profile.hostname, profile.profileKey, profile.environment?.scope])) : places;
  const shownSetups = search ? setups.filter(({ environment, detail }) => matchesSearch(search, [environment.name, detail, environment.scope, "set up"])) : setups;
  const isTeam = ({ scope }: { scope?: "user" | "team" } = {}) => scope === "team";
  // A setup in progress stays in view while its machine is offline.
  const isOffline = ({ environment }: SetupPlace) => !environment.isOnline && !environment.request;
  const groups = [
    { heading: "Your machines", places: shownPlaces.filter(({ profile }) => profile.isOnline && !isTeam(profile.environment)), setups: shownSetups.filter((item) => !isOffline(item) && !isTeam(item.environment)) },
    { heading: "Team machines", places: shownPlaces.filter(({ profile }) => profile.isOnline && isTeam(profile.environment)), setups: shownSetups.filter((item) => !isOffline(item) && isTeam(item.environment)) },
  ].filter((group) => group.places.length + group.setups.length > 0);
  const offline = { places: shownPlaces.filter(({ profile }) => !profile.isOnline), setups: shownSetups.filter(isOffline) };
  const offlineCount = offline.places.length + offline.setups.length;
  const showOffline = search !== "" || (offlineOpen ?? (groups.length === 0 || currentProfile?.isOnline === false));

  const rows = (group: { places: Place[]; setups: SetupPlace[] }) => (
    <>
      {group.places.map((place) => (
        <PlaceRow
          key={place.id}
          place={place}
          projectId={projectId}
          selected={place === current}
          load={running(place.profile.environmentId, place.profile.environment)}
          byKeyboard={byKeyboard}
          onPick={() => pick(place)}
        />
      ))}
      {group.setups.map(({ environment, machine: short, detail }) => (
        <SetupRow
          key={environment._id}
          environment={environment}
          name={short}
          detail={detail}
          load={running(environment._id, environment)}
          onSelect={() => {
            closeMenu();
            setup.selectFromMenu(environment, focusTrigger);
          }}
        />
      ))}
    </>
  );

  const selectorTrigger = (
    <ModelSelectorDropdownTrigger asChild>
      <Button
        ref={triggerRef}
        variant="ghost"
        size="sm"
        className={cn(
          "min-w-0 shrink gap-2",
          // Narrow composer bar: shows the folder only and never shrinks for the
          // pills to its right. Wide bars size to fit, and so does the placeholder, cut only by a full bar.
          current && !managed.trigger && "@max-lg/composer-bar:max-w-36 @max-lg/composer-bar:shrink-0",
          !disabled && "cursor-pointer",
          disabled && "cursor-default text-muted-foreground/80"
        )}
        aria-disabled={disabled}
        {...(setUpInstead && { "aria-haspopup": "dialog" as const })}
        onBlur={() => setCardSuppressed(false)}
        title={triggerTitle}
        aria-label={triggerTitle}
      >
        {!managed.trigger ? <EnvironmentDot isOnline={currentProfile?.isOnline ?? false} level={level} />
          : !managed.trigger.status ? <EnvironmentDot isOnline={managed.trigger.online} />
          : managed.trigger.status.failed ? <CircleAlert aria-hidden className="text-destructive" />
          : managed.trigger.online ? <Loader2 aria-hidden className="animate-spin text-muted-foreground" />
          : <Clock aria-hidden className="text-muted-foreground" />}
        {managed.trigger ? <span className="min-w-0 truncate">{managed.trigger.text}</span> : (
          <>
            <MiddleTruncate text={name} tailLength={7} />
            {machine && (
              // The machine gives up its width before the folder does.
              <span data-slot="working-directory-machine" className={cn("flex min-w-14 shrink-[9999] items-center gap-2 font-normal @max-lg/composer-bar:hidden", !disabled && "text-muted-foreground")}>
                <span aria-hidden>·</span>
                <MiddleTruncate text={machine} tailLength={7} />
              </span>
            )}
          </>
        )}
        <ChevronDown className="size-3 opacity-50" />
      </Button>
    </ModelSelectorDropdownTrigger>
  );

  return (
    <>
      <ModelSelectorDropdown
        modal={false}
        open={open}
        onOpenChange={(nextOpen) => {
          if (disabled) return;
          if (nextOpen) (setUpInstead ?? openMenu)();
          else closeMenu();
        }}
      >
        {currentProfile ? (
          <ProfileHoverCard profile={toProfileDetails(currentProfile, pathId)} load={loadSection(currentProfile, projectId)} disabled={open || cardSuppressed || setup.dialogOpen || managed.trigger !== null} triggerAsChild>
            {selectorTrigger}
          </ProfileHoverCard>
        ) : (
          selectorTrigger
        )}
        <ModelSelectorDropdownContent
          sheetTitle="Working directory"
          side={menuSide}
          sideOffset={8}
          className={places.some((place) => place.name.length > LONG_NAME) ? "w-[26rem]" : "w-96"}
          defaultHighlight={current?.id}
          shouldFilter={false}
        >
          {/* Focused on open so typing and arrows work at once; not on touch, where it would raise the keyboard. */}
          <ModelSelectorDropdownInput
            placeholder="Search folders and machines…"
            aria-label="Search folders and machines"
            value={search}
            onValueChange={setSearch}
            onKeyDown={(event) => {
              keepTab(event);
              setByKeyboard(ARROW_KEYS.includes(event.key));
            }}
            onBlur={() => setByKeyboard(false)}
            autoFocus={typeof window !== "undefined" && !window.matchMedia?.("(pointer: coarse)").matches}
          />
          {/* Leaves Manage machines in view; a drawer scrolls as a whole and drops this cap. */}
          <ModelSelectorDropdownList
            onPointerMove={() => setByKeyboard(false)}
            className="max-h-[min(22rem,calc(var(--radix-dropdown-menu-content-available-height)-6rem))] max-md:[&_[cmdk-item]]:h-10"
          >
            <ModelSelectorDropdownEmpty className="space-y-1 px-4 py-5">
              <p>No folders or machines found</p>
              {search && (
                <button type="button" className="cursor-pointer text-xs text-muted-foreground underline underline-offset-4" onMouseDown={(event) => event.preventDefault()} onClick={() => setSearch("")}>
                  Clear search
                </button>
              )}
            </ModelSelectorDropdownEmpty>
            {groups.map((group) => (
              <ModelSelectorDropdownGroup key={group.heading} heading={places.length + setups.length > 1 ? group.heading : undefined}>
                {rows(group)}
              </ModelSelectorDropdownGroup>
            ))}
            {offlineCount > 0 && (
              <ModelSelectorDropdownGroup heading={search ? "Offline" : undefined}>
                {!search && (
                  <ModelSelectorDropdownItem
                    value="offline"
                    showCheckIcon={false}
                    className="gap-1 pl-1.5 text-xs font-medium text-muted-foreground"
                    ref={offlineRef}
                    onSelect={() => {
                      setOfflineOpen(!showOffline);
                      // A full menu would show the new rows below its edge.
                      if (!showOffline) requestAnimationFrame(() => offlineRef.current?.scrollIntoView({ block: "start" }));
                    }}
                  >
                    <ChevronRight aria-hidden className={cn("size-3.5", showOffline && "rotate-90")} />
                    Offline ({offlineCount})
                    {/* An option can't carry aria-expanded. */}
                    <span className="sr-only"> {showOffline ? "expanded" : "collapsed"}</span>
                  </ModelSelectorDropdownItem>
                )}
                {showOffline && rows(offline)}
              </ModelSelectorDropdownGroup>
            )}
          </ModelSelectorDropdownList>
          <div className="mt-1 border-t border-border px-1 pt-1">
            <Button
              variant="ghost"
              size="sm"
              className="w-full cursor-pointer justify-start gap-2 px-2 text-muted-foreground max-md:min-h-10"
              // cmdk would take Enter for the highlighted row.
              onKeyDown={(event) => event.stopPropagation()}
              onClick={() => {
                closeMenu();
                setSettingsSection("environments");
              }}
            >
              <Settings2 aria-hidden /> Manage machines
            </Button>
          </div>
        </ModelSelectorDropdownContent>
      </ModelSelectorDropdown>
      {setup.dialog}
      {settingsSection && (
        <UserSettingsDialog open onOpenChange={(nextOpen) => { if (!nextOpen) setSettingsSection(null); }} section={settingsSection} onSectionChange={setSettingsSection} />
      )}
    </>
  );
}

/** What the trigger reads while no folder is selected. */
function placeholder(profile: WorkingDirectorySelectorProfile | undefined, pathId: string) {
  return profile && needsRepository(profile, pathId) ? "Choose a repository" : "Select working directory";
}

/** The whole selection in words, `acme / new-app / feat/x on Sandbox (busy)`: the trigger's title and accessible name. */
function describeSelection(profile: WorkingDirectorySelectorProfile | undefined, pathId: string) {
  if (!profile) return placeholder(profile, pathId);
  const level = profile.environment?.loadLevel;
  const labels: string[] = [];
  for (let entry = profile.paths.find(({ id }) => id === pathId); entry; entry = profile.paths.find(({ id }) => id === entry?.parentPathId)) labels.unshift(pathName(profile, entry));
  return `${labels.join(" / ") || placeholder(profile, pathId)} on ${fullMachineName(profile)}${level && level !== "calm" ? ` (${level})` : ""}`;
}
