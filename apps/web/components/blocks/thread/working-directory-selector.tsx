"use client";

import { folderRepos, isConfiguredPath, type CliKeyUsageLimit, type CliProfilePathEntry, type EnvironmentLoadLevel } from "@/convex/lib/contracts/validators";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { createPortal } from "react-dom";
import { MoreHorizontal, ChevronDown, CircleAlert, Clock, FolderGit2, Loader2, Pencil, Trash2 } from "lucide-react";
import { POPOVER_SURFACE_CLASS } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { MiddleTruncate } from "@/components/ui/middle-truncate";
import { api } from "@/convex/_generated/api";
import {
  ModelSelectorDropdown,
  ModelSelectorDropdownContent,
  ModelSelectorDropdownEmpty,
  ModelSelectorDropdownGroup,
  ModelSelectorDropdownInput,
  ModelSelectorDropdownItem,
  ModelSelectorDropdownList,
  ModelSelectorDropdownName,
  ModelSelectorDropdownTrigger,
} from "@/components/ai-elements/model-selector-dropdown";
import { RenameProfileDialog } from "@/components/blocks/thread/rename-profile-dialog";
import { DeleteProfileDialog } from "@/components/blocks/cli/profiles/delete-profile-dialog";
import { RenameEnvironmentDialog } from "@/components/blocks/user/settings/environments";
import { ProfileHoverCard } from "@/components/blocks/cli/profiles/profile-hover-card";
import { ProfileKeyBadge, toProfileDetails } from "@/components/blocks/cli/profiles/profile-details";
import { cn } from "@/lib/utils";
import type { Id } from "@/convex/_generated/dataModel";
import type { AvailableCliInfo } from "@/lib/threads/types";
import { EnvironmentDot, EnvironmentLoad, useRunningThreads } from "@/components/blocks/cli/environment-load";
import { NotSetUpGroup, useEnvironmentSetup, useManagedSend, type ManagedSend } from "@/components/blocks/cli/environment-setup";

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
  /** Heads the profile in the dropdown in place of its own name. */
  environment?: { name: string; mode: "shared" | "isolated"; scope?: "user" | "team"; isOnline?: boolean; loadLevel?: EnvironmentLoadLevel };
  paths: Array<{
    id: string;
    path: string;
    label: string;
    gitRemoteUrl?: string;
    kind?: CliProfilePathEntry["kind"];
    parentPathId?: string;
    branch?: string;
  }>;
};

interface WorkingDirectorySelectorProps {
  profiles: WorkingDirectorySelectorProfile[];
  profileId: string;
  pathId: string;
  onChange: (profileId: string, pathId: string) => void;
  disabled?: boolean;
  compact?: boolean;
  /** Offers the caller's environments not yet set up here (cli-user-environments.md#first-use-in-a-project). */
  projectId?: Id<"projects">;
  /** Holds a message until the computer it was sent to is set up (cli-user-environments.md#managed-setup). */
  managedSend?: ManagedSend;
}

/** An environment's profile reads as the environment everywhere in the selector. */
function displayName(profile: WorkingDirectorySelectorProfile) {
  return profile.environment?.name ?? profile.name;
}

/** The card's Load section while the machine is up, even when this profile's worker is down. */
function loadSection({ environmentId, environment }: WorkingDirectorySelectorProfile, projectId: Id<"projects"> | undefined) {
  return environmentId && environment?.isOnline ? <EnvironmentLoad.Section environmentId={environmentId} projectId={projectId} /> : undefined;
}

function truncatePath(path: string, maxLength = 40) {
  if (path.length <= maxLength) return path;
  return "..." + path.slice(-(maxLength - 3));
}

function isProfileOptionsTarget(target: EventTarget | null) {
  if (!(target instanceof Element)) {
    return false;
  }

  return target.closest("[data-profile-options-menu]") !== null || target.closest("[data-profile-options-trigger]") !== null
    || target.closest("[data-folder-repos-menu]") !== null;
}

type OptionsMenuState = {
  profile: WorkingDirectorySelectorProfile;
  top: number;
  left: number;
};

const PROFILE_OPTIONS_MENU_WIDTH = 144;
const PROFILE_OPTIONS_VIEWPORT_PADDING = 8;

export function WorkingDirectorySelector({
  profiles,
  profileId,
  pathId,
  onChange,
  disabled = false,
  compact = false,
  projectId,
  managedSend,
}: WorkingDirectorySelectorProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [profileToRename, setProfileToRename] = useState<WorkingDirectorySelectorProfile | null>(null);
  const [environmentToRename, setEnvironmentToRename] = useState<{ _id: Id<"environments">; name: string } | null>(null);
  const [profileToDelete, setProfileToDelete] = useState<WorkingDirectorySelectorProfile | null>(null);
  const [optionsMenu, setOptionsMenu] = useState<OptionsMenuState | null>(null);
  const renameMenuItemRef = useRef<HTMLButtonElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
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
  const renameProfile = useMutation(api.cli.profiles.rename);
  const setup = useEnvironmentSetup(disabled ? undefined : projectId);
  const loadId = useId();
  const running = useRunningThreads(projectId, open);

  // A setup submitted here selects its new working directory once the profile registers.
  const setUpProfile = setup.awaiting ? profiles.find((profile) => profile.environmentId === setup.awaiting) : undefined;
  const setUpPathId = setUpProfile?.paths.find(isConfiguredPath)?.id;
  const { settle } = setup;
  useEffect(() => {
    if (disabled || !setUpProfile || !setUpPathId) return;
    settle();
    onChange(setUpProfile._id, setUpPathId);
  }, [disabled, setUpProfile, setUpPathId, settle, onChange]);

  const currentProfile = profiles.find((p) => p._id === profileId);
  const currentPath = currentProfile?.paths.find((p) => p.id === pathId);
  // Focus comes back to the trigger; that must not pop its card over the composer.
  const focusTrigger = () => {
    setCardSuppressed(true);
    return triggerRef.current;
  };
  const managed = useManagedSend(setup, { selected: currentProfile && currentPath ? currentProfile : null, composer: managedSend, returnFocus: focusTrigger });
  // A repo reads `acme / new-app`, its worktree `acme / new-app / feat/x`, so two folders' `api` repos stay apart.
  const currentRepo = currentPath?.kind === "repo"
    ? currentPath
    : currentPath?.kind === "worktree" ? currentProfile?.paths.find((p) => p.id === currentPath.parentPathId && p.kind === "repo") : undefined;
  const currentFolder = currentRepo && currentProfile?.paths.find((p) => p.id === currentRepo.parentPathId);
  const currentPathLabel = currentPath && [currentFolder?.label, currentRepo !== currentPath ? currentRepo?.label : undefined, currentPath.label]
    .filter(Boolean).join(" / ");
  // A Space's one folder is named after the environment, so beside the environment's name only the repo tells more.
  const triggerPathLabel = currentFolder && currentProfile?.environment?.scope === "team" ? currentPathLabel?.slice(currentFolder.label.length + 3) : currentPathLabel;
  const level = currentProfile?.environment?.loadLevel;
  const triggerTitle = managed.trigger ? managed.trigger.text
    : currentProfile ? `${displayName(currentProfile)}${currentPathLabel ? ` / ${currentPathLabel}` : ""}${level && level !== "calm" ? ` (${level})` : ""}` : "Select working directory";
  // Inside a folder, a narrow bar shows the repo, not the profile name; the branch chip names a worktree.
  const narrowLabel = currentFolder && !managed.trigger ? currentRepo?.label : undefined;

  const shouldShowPathInTrigger = !!currentPath && !compact && !managed.trigger;

  const handleSelect = (selectedProfileId: string, selectedPathId: string) => {
    if (disabled) return;
    managed.release();
    onChange(selectedProfileId, selectedPathId);
    setCardSuppressed(true);
    setOpen(false);
    setSearch("");
    setOptionsMenu(null);
  };

  const handleRenameRequest = (profile: WorkingDirectorySelectorProfile) => {
    if (disabled) return;
    setOptionsMenu(null);
    // An environment's profile is named by the environment, so Rename renames the environment.
    if (profile.environmentId && profile.environment) setEnvironmentToRename({ _id: profile.environmentId, name: profile.environment.name });
    else setProfileToRename(profile);
  };

  const handleDeleteRequest = (profile: WorkingDirectorySelectorProfile) => {
    if (disabled) return;
    setOptionsMenu(null);
    setProfileToDelete(profile);
  };

  const handleRename = useCallback(
    async (selectedProfileId: Id<"cliProfiles">, name: string) => {
      await renameProfile({
        profileId: selectedProfileId,
        name,
      });
    },
    [renameProfile]
  );

  const closeOptionsMenu = useCallback(() => {
    setOptionsMenu(null);
  }, []);

  const openOptionsMenu = useCallback(
    (profile: WorkingDirectorySelectorProfile, trigger: HTMLElement, nextOpen?: boolean) => {
      if (disabled) {
        return;
      }

      if (nextOpen === false) {
        setOptionsMenu(null);
        return;
      }

      const rect = trigger.getBoundingClientRect();
      const left = Math.min(
        Math.max(PROFILE_OPTIONS_VIEWPORT_PADDING, rect.right - PROFILE_OPTIONS_MENU_WIDTH),
        window.innerWidth - PROFILE_OPTIONS_MENU_WIDTH - PROFILE_OPTIONS_VIEWPORT_PADDING
      );

      setOptionsMenu({
        profile,
        left,
        top: rect.bottom + 4,
      });
    },
    [disabled]
  );

  useEffect(() => {
    if (!optionsMenu) {
      return;
    }

    // A Space's menu has no Rename, so Delete takes focus.
    (renameMenuItemRef.current ?? document.querySelector<HTMLElement>(`#profile-options-menu-${optionsMenu.profile._id} [role=menuitem]`))?.focus();

    const handlePointerDown = (event: PointerEvent) => {
      if (isProfileOptionsTarget(event.target)) {
        return;
      }

      closeOptionsMenu();
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeOptionsMenu();
      }
    };

    const handleViewportChange = () => {
      closeOptionsMenu();
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleEscape);
    window.addEventListener("resize", handleViewportChange);
    window.addEventListener("scroll", handleViewportChange, true);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleEscape);
      window.removeEventListener("resize", handleViewportChange);
      window.removeEventListener("scroll", handleViewportChange, true);
    };
  }, [closeOptionsMenu, optionsMenu]);

  const selectorTrigger = (
    <ModelSelectorDropdownTrigger asChild>
      <Button
        ref={triggerRef}
        variant="ghost"
        size="sm"
        className={cn(
          "min-w-0 shrink gap-2",
          // Narrow composer bar: shows the profile name only and never shrinks for the
          // pills to its right. Wide bars size to fit, and so does the placeholder, cut only by a full bar.
          currentProfile && !managed.trigger && "@max-lg/composer-bar:max-w-36 @max-lg/composer-bar:shrink-0",
          compact && "max-w-40 px-2",
          !disabled && "cursor-pointer",
          disabled && "cursor-default text-muted-foreground/80"
        )}
        aria-disabled={disabled}
        onBlur={() => setCardSuppressed(false)}
        title={triggerTitle}
        aria-label={triggerTitle}
      >
        {!managed.trigger ? <EnvironmentDot isOnline={currentProfile?.isOnline ?? false} level={level} />
          : !managed.trigger.status ? <EnvironmentDot isOnline={managed.trigger.online} />
          : managed.trigger.status.failed ? <CircleAlert aria-hidden className="text-destructive" />
          : managed.trigger.online ? <Loader2 aria-hidden className="animate-spin text-muted-foreground" />
          : <Clock aria-hidden className="text-muted-foreground" />}
        <span className="flex min-w-0">
          <span className={cn("min-w-0 truncate", narrowLabel && "@max-lg/composer-bar:hidden")}>{managed.trigger ? managed.trigger.text : currentProfile ? displayName(currentProfile) : "Select working directory"}</span>
          {narrowLabel && (
            <span data-narrow-label className="hidden min-w-0 truncate @max-lg/composer-bar:inline">{narrowLabel}</span>
          )}
          {shouldShowPathInTrigger && (
            // Capped and middle-truncated: long worktree labels share their prefix, the end tells them apart.
            <span className={cn("flex min-w-0 max-w-56 @max-lg/composer-bar:hidden", !disabled && "text-muted-foreground")}>
              <span className="shrink-0 whitespace-pre">{" / "}</span>
              <MiddleTruncate text={triggerPathLabel ?? currentPath.label} />
            </span>
          )}
        </span>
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
          if (nextOpen && triggerRef.current) {
            const rect = triggerRef.current.getBoundingClientRect();
            setMenuSide(rect.top > window.innerHeight - rect.bottom ? "top" : "bottom");
          }
          setOpen(nextOpen);
          if (!nextOpen) {
            setCardSuppressed(true);
            setOptionsMenu(null);
            setSearch("");
          }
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
          sheetTitle="Environment and folder"
          side={menuSide}
          defaultHighlight={
            !currentProfile || !currentPath
              ? undefined
              : currentFolder && currentRepo === currentPath
                ? `${displayName(currentProfile)} ${currentFolder.label} ${currentPath.label} ${currentPath.path}`
                : `${displayName(currentProfile)} ${currentPath.label} ${currentPath.path}`
          }
          onFocusOutside={(event) => {
            if (isProfileOptionsTarget(event.target)) {
              event.preventDefault();
            }
          }}
          onInteractOutside={(event) => {
            if (isProfileOptionsTarget(event.target)) {
              event.preventDefault();
            }
          }}
        >
          {/* Focused on open so typing and arrows work at once; not on touch, where it would raise the keyboard. */}
          <ModelSelectorDropdownInput
            placeholder="Search working directories..."
            value={search}
            onValueChange={setSearch}
            autoFocus={typeof window !== "undefined" && !window.matchMedia?.("(pointer: coarse)").matches}
          />
          <ModelSelectorDropdownList>
            <ModelSelectorDropdownEmpty>No working directories found.</ModelSelectorDropdownEmpty>
            {profiles.map((profile) => {
              const { environment, isOnline } = profile;
              const description = running(profile.environmentId, environment);
              const descriptionId = `${loadId}-${profile._id}`;
              return (
              <ModelSelectorDropdownGroup
                key={profile._id}
                className="overflow-visible"
                heading={
                  <span className="flex w-full items-center gap-1.5 whitespace-nowrap">
                    <ProfileHoverCard
                      key={`${profile._id}-${optionsMenu ? "blocked" : "active"}`}
                      profile={toProfileDetails(profile, profile._id === profileId ? pathId : undefined)}
                      load={loadSection(profile, projectId)}
                      disabled={optionsMenu !== null}
                      // Leave room for the options button and the menu padding.
                      sideOffset={disabled ? 24 : 56}
                    >
                      <EnvironmentDot isOnline={isOnline} level={environment?.loadLevel} />
                      {/* An environment's profile is headed by the environment, so renaming it renames the heading. */}
                      <span className="truncate text-sm text-foreground">{displayName(profile)}</span>
                      {/* A Space's key repeats as its folder below. */}
                      {profile.profileKey && environment?.scope !== "team" && <ProfileKeyBadge profileKey={profile.profileKey} className="text-[11px]" />}
                      {environment?.scope === "team" && (
                        <span className="shrink-0 rounded-sm bg-muted px-1 py-0 text-[10px] text-muted-foreground">Team</span>
                      )}
                    </ProfileHoverCard>
                    {description && <span hidden id={descriptionId}>{description}</span>}
                    {!disabled && (
                      <button
                        type="button"
                        data-profile-options-trigger={profile._id}
                        aria-label={`Profile options for ${displayName(profile)}`}
                        aria-describedby={description ? descriptionId : undefined}
                        aria-haspopup="menu"
                        aria-expanded={optionsMenu?.profile._id === profile._id}
                        aria-controls={`profile-options-menu-${profile._id}`}
                        className="ml-auto inline-flex size-6 shrink-0 items-center justify-center rounded-sm bg-muted text-muted-foreground hover:text-foreground cursor-pointer"
                        onMouseDown={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                        }}
                        onKeyDown={(event) => {
                          event.stopPropagation();
                          if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
                            event.preventDefault();
                            openOptionsMenu(profile, event.currentTarget, optionsMenu?.profile._id !== profile._id);
                          }
                        }}
                        onClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          openOptionsMenu(profile, event.currentTarget, optionsMenu?.profile._id !== profile._id);
                        }}
                      >
                        <MoreHorizontal className="size-4" />
                      </button>
                    )}
                  </span>
                }
              >
                {/* Worktrees are selected via the base-ref selector; a folder's repos list under it
                    (cli-multi-repo-projects.md#picking-a-repo). */}
                {profile.paths.filter(isConfiguredPath).map((path) => (
                  <FolderRows
                    key={path.id}
                    profileName={displayName(profile)}
                    loadDescriptionId={description ? descriptionId : undefined}
                    keywords={environment?.scope === "team" ? ["Team"] : undefined}
                    folder={path}
                    repos={folderRepos(profile.paths, path.id)}
                    selectedId={profile._id === profileId ? pathId : undefined}
                    searching={search !== ""}
                    onPick={(entryId) => handleSelect(profile._id, entryId)}
                  />
                ))}
              </ModelSelectorDropdownGroup>
              );
            })}
            <NotSetUpGroup
              setup={setup}
              running={running}
              profileNames={profiles.map(displayName)}
              onSetUp={(environment) => {
                setOpen(false);
                setSearch("");
                setup.selectFromMenu(environment, focusTrigger);
              }}
            />
          </ModelSelectorDropdownList>
        </ModelSelectorDropdownContent>
      </ModelSelectorDropdown>
      {optionsMenu &&
        createPortal(
          <div
            id={`profile-options-menu-${optionsMenu.profile._id}`}
            role="menu"
            aria-label={`Options for ${optionsMenu.profile.name}`}
            data-profile-options-menu
            className={cn(POPOVER_SURFACE_CLASS, "pointer-events-auto fixed z-[60] w-36 overflow-hidden")}
            style={{
              left: optionsMenu.left,
              top: optionsMenu.top,
            }}
            onClick={(event) => {
              event.stopPropagation();
            }}
          >
            {/* A Space is the member's, but its name is the team environment's, which only org admins rename. */}
            {optionsMenu.profile.environment?.scope !== "team" && <button
              ref={renameMenuItemRef}
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2 px-2 py-1.5 text-sm text-foreground cursor-pointer hover:bg-muted focus:bg-muted focus:outline-none"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                handleRenameRequest(optionsMenu.profile);
              }}
            >
              <Pencil className="size-3.5" />
              Rename
            </button>}
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2 px-2 py-1.5 text-sm text-destructive cursor-pointer hover:bg-muted focus:bg-muted focus:outline-none"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                handleDeleteRequest(optionsMenu.profile);
              }}
            >
              <Trash2 className="size-3.5" />
              Delete
            </button>
          </div>,
          document.body
        )}
      <RenameProfileDialog
        open={profileToRename !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setProfileToRename(null);
          }
        }}
        profileId={profileToRename?._id}
        currentName={profileToRename?.name ?? ""}
        hostname={profileToRename?.hostname}
        profileKey={profileToRename?.profileKey}
        onRename={handleRename}
      />
      <RenameEnvironmentDialog environment={environmentToRename} onClose={() => setEnvironmentToRename(null)} />
      {setup.dialog}
      <DeleteProfileDialog
        profile={profileToDelete}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setProfileToDelete(null);
        }}
      />
    </>
  );
}

/** A configured path's row, then its repos indented under it. */
function FolderRows({
  profileName,
  loadDescriptionId,
  keywords,
  folder,
  repos,
  selectedId,
  searching,
  onPick,
}: {
  profileName: string;
  loadDescriptionId?: string;
  /** Searchable but not part of the value, which defaultHighlight matches. */
  keywords?: string[];
  folder: CliProfilePathEntry;
  repos: CliProfilePathEntry[];
  selectedId: string | undefined;
  searching: boolean;
  onPick: (entryId: string) => void;
}) {
  return (
    <>
      <ModelSelectorDropdownItem
        value={`${profileName} ${folder.label} ${folder.path}`}
        keywords={keywords}
        aria-describedby={loadDescriptionId}
        onSelect={() => onPick(folder.id)}
        data-checked={folder.id === selectedId ? true : undefined}
      >
        <ModelSelectorDropdownName>
          <span className="flex flex-col gap-0.5">
            <span>{folder.label}</span>
            <span className="truncate text-[10px] text-muted-foreground/60">{truncatePath(folder.path)}</span>
          </span>
        </ModelSelectorDropdownName>
      </ModelSelectorDropdownItem>
      {repos.map((repo) => (
        <ModelSelectorDropdownItem
          key={repo.id}
          className="pl-6"
          value={`${profileName} ${folder.label} ${repo.label} ${repo.path}`}
          keywords={keywords}
          aria-describedby={loadDescriptionId}
          onSelect={() => onPick(repo.id)}
          data-checked={repo.id === selectedId ? true : undefined}
        >
          <FolderGit2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <ModelSelectorDropdownName>
            {/* Search can filter the folder row out, so the repo names its folder then. */}
            <span className={searching ? "text-muted-foreground" : "sr-only"}>{folder.label} / </span>
            {repo.label}
          </ModelSelectorDropdownName>
        </ModelSelectorDropdownItem>
      ))}
    </>
  );
}
