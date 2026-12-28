"use client";

import { useId, useState, type ReactNode } from "react";
import { useCommandState } from "cmdk";
import { Check, CircleHelp } from "lucide-react";
import { ModelSelectorDropdownItem } from "@/components/ai-elements/model-selector-dropdown";
import { EnvironmentDot, EnvironmentLoad } from "@/components/blocks/cli/environment-load";
import { ProfileHoverCard } from "@/components/blocks/cli/profiles/profile-hover-card";
import { toProfileDetails } from "@/components/blocks/cli/profiles/profile-details";
import { MiddleTruncate } from "@/components/ui/middle-truncate";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Id } from "@/convex/_generated/dataModel";
import { useIsMobile } from "@/hooks/browser/use-mobile";
import { cn } from "@/lib/utils";
import type { Place, WorkingDirectorySelectorProfile } from "./places";

/** Names past this many characters get a wider menu and a fixed machine column. */
export const LONG_NAME = 30;

/** The card's Load section while the machine is up, even when this profile's worker is down. */
export function loadSection({ environmentId, environment }: WorkingDirectorySelectorProfile, projectId: Id<"projects"> | undefined) {
  return environmentId && environment?.isOnline ? <EnvironmentLoad.Section environmentId={environmentId} projectId={projectId} /> : undefined;
}

type PlaceRowProps = {
  place: Place;
  projectId: Id<"projects"> | undefined;
  selected: boolean;
  /** Its machine's load, for screen readers; the hover card has the numbers. */
  load: string | null;
  /** The arrow keys, not the pointer, moved the highlight. */
  byKeyboard: boolean;
  onPick: () => void;
};

export function PlaceRow(props: PlaceRowProps) {
  const { place, projectId, selected, load, onPick } = props;
  const { profile, name, machine, detail } = place;
  const loadId = useId();
  const overloaded = profile.isOnline && profile.environment?.loadLevel === "overloaded";
  const label = (
    <>
      <MiddleTruncate text={name} tailLength={8} />
      {detail && <MiddleTruncate text={detail} tailLength={6} className="text-xs text-muted-foreground" />}
      {selected && <><Check aria-hidden className="size-3.5" /><span className="sr-only">selected</span></>}
    </>
  );
  const end = (
    <>
      {overloaded && <span className="ml-auto shrink-0 text-xs text-destructive">Overloaded</span>}
      {/* The machine gives up its width before the folder does. */}
      <span className={cn("flex min-w-16 shrink-[9999] justify-end text-right text-xs text-muted-foreground", !overloaded && "ml-auto", name.length > LONG_NAME && "max-w-16 md:max-w-20")}>
        <MiddleTruncate text={machine} tailLength={3} />
      </span>
      {load && <span hidden id={loadId}>{load}</span>}
    </>
  );
  const item = {
    value: place.id,
    onSelect: onPick,
    showCheckIcon: false,
    "data-checked": selected || undefined,
    "aria-describedby": load ? loadId : undefined,
  };
  const card = { profile: toProfileDetails(profile, selected ? place.entry.id : undefined), load: loadSection(profile, projectId), triggerAsChild: true };
  const dot = <EnvironmentDot isOnline={profile.isOnline} level={profile.environment?.loadLevel} />;
  if (place.repoCount) {
    return (
      <AllRepositoriesRow {...props} item={item} dot={dot} label={label}>
        <ProfileHoverCard {...card} sideOffset={16}><span className="flex min-w-16 shrink-[9999] items-center justify-end gap-2">{end}</span></ProfileHoverCard>
      </AllRepositoriesRow>
    );
  }
  return (
    <ProfileHoverCard {...card}>
      <ModelSelectorDropdownItem {...item}>
        {dot}
        <span className="flex min-w-0 items-center gap-1.5">{label}</span>
        {end}
      </ModelSelectorDropdownItem>
    </ProfileHoverCard>
  );
}

/** A folder standing for all its repositories: hovering its name, reaching it with the arrow keys, or its (?) explains the choice. */
function AllRepositoriesRow({ place, byKeyboard, item, dot, label, children }: PlaceRowProps & {
  item: { value: string; onSelect: () => void; "aria-describedby": string | undefined };
  dot: ReactNode;
  label: ReactNode;
  children: ReactNode;
}) {
  const isMobile = useIsMobile();
  const helpId = useId();
  const active = useCommandState((state) => state.value === item.value);
  const [open, setOpen] = useState(false);
  const visible = open || (byKeyboard && active);
  const { profile, entry, machine, repoCount } = place;
  const help = profile.environment?.scope === "team"
    ? `Threads on ${machine} run in one repository. Pick one to start.`
    : `Pick one repository for Git views and worktrees. Choose all ${repoCount} to start in ${entry.label} without a worktree.`;
  return (
    <Tooltip open={!isMobile && visible}>
      {/* The whole row is the anchor, so the tooltip clears the menu; only its name opens it. */}
      <TooltipTrigger asChild>
        <ModelSelectorDropdownItem {...item} aria-describedby={[helpId, item["aria-describedby"]].filter(Boolean).join(" ")}>
          {dot}
          <span
            className="flex min-w-0 flex-1 items-center gap-1.5"
            onPointerEnter={(event) => { if (event.pointerType === "mouse" && !isMobile) setOpen(true); }}
            onPointerLeave={(event) => { if (event.pointerType === "mouse" && !isMobile) setOpen(false); }}
          >
            {label}
            <button
              type="button"
              aria-label="About choosing all repositories"
              aria-describedby={helpId}
              className="shrink-0 cursor-pointer rounded-sm text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:-my-2 max-md:p-2"
              onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) setOpen(true); }}
              onBlur={() => setOpen(false)}
              // cmdk takes Enter for the highlighted row, and the menu swallows Tab.
              onKeyDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                setOpen(isMobile ? !open : true);
              }}
            >
              <CircleHelp className="size-3.5" />
            </button>
          </span>
          {children}
        </ModelSelectorDropdownItem>
      </TooltipTrigger>
      {/* A drawer has no room beside it, so the text takes its own space under the row. */}
      <span id={helpId} className={isMobile && visible ? "mx-2 my-1 block rounded-md bg-foreground px-3 py-2 text-xs leading-5 text-background" : "sr-only"}>{help}</span>
      <TooltipContent
        side="right"
        sideOffset={16}
        collisionPadding={8}
        className="z-[80] max-w-[min(16rem,var(--radix-tooltip-content-available-width))] leading-5"
      >
        {help}
      </TooltipContent>
    </Tooltip>
  );
}
