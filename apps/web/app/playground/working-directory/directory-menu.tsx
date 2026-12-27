import { useCommandState } from "cmdk";
import { Check, ChevronDown, ChevronRight, CircleAlert, CircleHelp, Loader2, Settings2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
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
import { EnvironmentDot } from "@/components/blocks/cli/environment-load";
import { ProfileHoverCard } from "@/components/blocks/cli/profiles/profile-hover-card";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, TitledDialog } from "@/components/ui/dialog";
import { useIsMobile } from "@/hooks/browser/use-mobile";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { machineName, parentLabel, placeName, type Example, type Place } from "./fixtures";

// Keep the ellipsis and suffix in one text run until MiddleTruncate handles split whitespace.
function DirectoryName({ text, tailLength }: { text: string; tailLength: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [label, setLabel] = useState(text);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = document.createElement("canvas").getContext("2d");
    if (!measure) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width } = entry.contentRect;
      const { fontWeight, fontSize, fontFamily } = getComputedStyle(el);
      measure.font = `${fontWeight} ${fontSize} ${fontFamily}`;
      let name = text;
      for (let end = text.length - tailLength - 1; end >= 0 && measure.measureText(name).width > width + 0.5; end--) {
        name = text.slice(0, end).trimEnd() + "…" + text.slice(-tailLength).trimStart();
      }
      setLabel(name);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, tailLength]);

  return (
    <span ref={ref} className="grid min-w-0 grid-cols-[minmax(0,1fr)] overflow-hidden whitespace-pre">
      <span aria-hidden className="invisible col-start-1 row-start-1">{text}</span>
      <span className="col-start-1 row-start-1 truncate whitespace-pre">{label}</span>
    </span>
  );
}

function Dot({ place }: { place: Place }) {
  return <EnvironmentDot isOnline={!place.offline} level={place.overloaded ? "overloaded" : "calm"} />;
}

function Details({ place, children, disabled }: { place: Place; children: ReactNode; disabled?: boolean }) {
  return (
    <ProfileHoverCard
      triggerAsChild
      disabled={disabled}
      profile={{
        name: place.machine,
        hostname: place.machine,
        profileKey: place.profileKey,
        isOnline: !place.offline,
        loadLevel: place.overloaded ? "overloaded" : "calm",
        lastConnectedAt: place.offline ? Date.parse("2026-12-26T15:46:40Z") : undefined,
        runtimes: [{ type: "codex", version: "0.9.0" }],
        paths: [{ id: place.path, path: place.path, label: place.path.split("/").at(-1)! }],
      }}
      load={place.overloaded && (
        <p className="text-xs"><span className="font-medium text-destructive">Overloaded</span> · 8 running, 3 queued. New runs may be slow or fail.</p>
      )}
    >
      {children}
    </ProfileHoverCard>
  );
}

function value(place: Place) {
  return [
    placeName(place), place.machine, place.profileKey, !place.setup && place.path,
    place.team ? "team" : "your", place.offline ? "offline" : "online",
    place.overloaded && "overloaded", place.setup && "setup",
  ].filter(Boolean).join(" ");
}

const LONG_NAME = 30;
const REPO_HELP = "Pick one repository for Git views and worktrees. Choose all three to start in acme without a worktree.";

function RepositoryRow({ place, keyboard, label, host, checked, onPick }: {
  place: Place;
  keyboard: boolean;
  label: ReactNode;
  host: ReactNode;
  checked: boolean;
  onPick: () => void;
}) {
  const mobile = useIsMobile();
  // cmdk leaves focus in search while the arrows move the active option.
  const active = useCommandState((state) => state.value === value(place));
  const [open, setOpen] = useState(false);

  const visible = open || (keyboard && active);
  return (
    <Tooltip disableHoverableContent open={!mobile && visible} onOpenChange={mobile ? undefined : setOpen}>
      <ModelSelectorDropdownItem
        value={value(place)}
        onSelect={onPick}
        showCheckIcon={false}
        data-checked={checked || undefined}
        aria-label={optionLabel(place, checked)}
        aria-describedby="directory-repository-help"
      >
        <Dot place={place} />
        <TooltipTrigger asChild>
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            {label}
            <button
              type="button"
              aria-label="About choosing all repositories"
              aria-describedby="directory-repository-help"
              className="cursor-pointer rounded-sm text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
              onFocus={(event) => { if (event.target.matches(":focus-visible")) setOpen(true); }}
              onBlur={() => setOpen(false)}
              onKeyDown={(event) => event.stopPropagation()}
              onClick={(event) => { event.stopPropagation(); setOpen(mobile ? !open : true); }}
            >
              <CircleHelp className="size-3.5" />
            </button>
          </span>
        </TooltipTrigger>
        <Details place={place}>{host}</Details>
      </ModelSelectorDropdownItem>
      <span id="directory-repository-help" role={mobile && visible ? "tooltip" : undefined} className={mobile && visible
        ? "mx-2 my-1 block rounded-md bg-foreground px-3 py-2 text-xs leading-5 text-background"
        : "sr-only"}>
        {REPO_HELP}
      </span>
      {!mobile && (
        // Clear the 64px machine label, row gap and menu padding.
        <TooltipContent
          side="right"
          sideOffset={104}
          collisionPadding={8}
          className="z-[80] max-w-[min(16rem,var(--radix-tooltip-content-available-width))] leading-5"
        >
          {REPO_HELP}
        </TooltipContent>
      )}
    </Tooltip>
  );
}

function optionLabel(place: Place, checked: boolean, parent?: string) {
  return [
    checked && "Selected working directory", placeName(place), parent, place.machine,
    place.offline && "offline", place.overloaded && "overloaded",
  ].filter(Boolean).join(", ");
}

function PlaceRow({ place, machine, parent, checked, onPick, busy, keyboard }: {
  machine: string;
  keyboard: boolean;
  place: Place;
  parent?: string;
  checked: boolean;
  busy: boolean;
  onPick: () => void;
}) {
  const { setup } = place;
  if (setup) {
    return (
      <ModelSelectorDropdownItem value={value(place)} disabled={setup === "new" && busy} onSelect={onPick} showCheckIcon={false}>
        <Dot place={place} />
        <span className="flex-1 truncate">{machine}</span>
        {setup === "new" && <span className="text-xs font-medium">Set up</span>}
        {setup === "pending" && <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />Setting up…</span>}
        {setup === "failed" && <span className="flex items-center gap-1.5 text-xs text-destructive"><CircleAlert className="size-3.5" />Setup failed</span>}
      </ModelSelectorDropdownItem>
    );
  }

  const name = placeName(place);
  const label = (
    <>
      <DirectoryName text={name} tailLength={8} />
      {parent && <span className="truncate text-xs text-muted-foreground">in {parent}</span>}
      {checked && <Check aria-hidden className="size-3.5" />}
    </>
  );
  const host = (
    <span className={cn(
      "flex min-w-16 shrink-[9999] justify-end text-right text-xs text-muted-foreground",
      !place.overloaded && "ml-auto",
      // Keep the same part of a long hostname visible when the check moves.
      name.length > LONG_NAME && "max-w-16 md:max-w-20",
    )}>
      <DirectoryName text={machine} tailLength={3} />
    </span>
  );
  if (place.repoCount) {
    return <RepositoryRow place={place} keyboard={keyboard} label={label} host={host} checked={checked} onPick={onPick} />;
  }
  return (
    <Details place={place}>
      <ModelSelectorDropdownItem
        value={value(place)}
        onSelect={onPick}
        showCheckIcon={false}
        data-checked={checked || undefined}
        aria-label={optionLabel(place, checked, parent)}
      >
        <Dot place={place} />
        <span className="flex min-w-0 items-center gap-1.5">{label}</span>
        {place.overloaded && <span className="ml-auto text-xs text-destructive">Overloaded</span>}
        {host}
      </ModelSelectorDropdownItem>
    </Details>
  );
}

function MachineList({ places }: { places: Place[] }) {
  const machines = new Map(places.filter((p) => !p.team).map((p) => [p.profileKey, p]));
  return (
    <ul className="divide-y">
      {Array.from(machines.values()).map((place) => (
        <li key={place.profileKey} className="space-y-1 py-3 text-sm">
          <div className="flex items-center gap-2 font-medium"><Dot place={place} />{machineName(place, places)}</div>
          <p className="pl-4 text-xs text-muted-foreground">{place.profileKey === "na-os"
            ? "Agents run as you and can read your files."
            : "Each project runs in its own sandbox."}</p>
        </li>
      ))}
    </ul>
  );
}

export function DirectoryMenu({ example, selected, onPick, machineFirst = false }: {
  example: Example;
  selected: Place;
  onPick: (place: Place) => void;
  machineFirst?: boolean;
}) {
  const [places, setPlaces] = useState(example.places);
  const [open, setOpen] = useState(example.id !== "compare");
  const [search, setSearch] = useState(example.id === "empty" ? "zephyr" : "");
  const [keyboard, setKeyboard] = useState(false);
  const [expanded, setExpanded] = useState(!!selected.offline);
  const [managing, setManaging] = useState(false);
  const [status, setStatus] = useState<Place>();
  const [installing, setInstalling] = useState<Place>();
  const [suppressCard, setSuppressCard] = useState(false);

  function closeMenu() {
    setOpen(false);
    setKeyboard(false);
    setSearch("");
    setSuppressCard(true);
  }

  function changeOpen(next: boolean) {
    if (!next) return closeMenu();
    setExpanded(!!selected.offline);
    setOpen(true);
  }

  useEffect(() => {
    if (!installing) return;
    const timer = setTimeout(() => {
      const ready = { ...installing, setup: undefined };
      setPlaces((current) => current.map((place) => place === installing ? ready : place));
      setInstalling(undefined);
      setStatus(undefined);
      onPick(ready);
      closeMenu();
    }, 2400);
    return () => clearTimeout(timer);
  }, [installing, onPick]);

  function startSetup(place: Place) {
    const pending = { ...place, setup: "pending" as const };
    setPlaces(places.map((row) => row === place ? pending : row));
    setInstalling(pending);
  }

  // cmdk alone would match "cli" across the path and "online" on unrelated rows.
  const query = search.toLowerCase().trim();
  const matches = places.filter((place) => value(place).toLowerCase().includes(query));
  const personal = matches.filter((p) => !p.team && !p.offline);
  const team = matches.filter((p) => p.team && !p.offline);
  const offline = matches.filter((p) => p.offline);
  const parent = parentLabel(selected, places);
  const label = parent ? `${placeName(selected)} in ${parent}` : placeName(selected);
  const machine = machineName(selected, places);

  function rows(group: Place[]) {
    return group.map((place) => (
      <PlaceRow
        key={value(place)}
        place={place}
        machine={machineName(place, places)}
        keyboard={keyboard}
        parent={parentLabel(place, places)}
        checked={place === selected}
        busy={!!installing}
        onPick={() => {
          if (place.setup === "new") {
            startSetup(place);
          } else if (place.setup) {
            closeMenu();
            setStatus(place);
          } else {
            onPick(place);
            closeMenu();
          }
        }}
      />
    ));
  }

  return (
    <>
      <ModelSelectorDropdown modal={false} open={open} onOpenChange={changeOpen}>
        <Details place={selected} disabled={open || suppressCard}>
          <ModelSelectorDropdownTrigger asChild>
            <Button
              variant="ghost" size="sm"
              className="min-w-0 shrink gap-2"
              aria-label={`Working directory, ${selected.path} on ${machine}`}
              onPointerLeave={() => setSuppressCard(false)}
              onBlur={() => setSuppressCard(false)}
            >
              <Dot place={selected} />
              <DirectoryName text={machineFirst ? machine : label} tailLength={7} />
              <span className={cn("hidden min-w-0 items-center gap-2 font-normal text-muted-foreground @xs/composer:flex", !machineFirst && "min-w-14 shrink-[9999]")}>
                <span>·</span>
                <DirectoryName text={machineFirst ? label : machine} tailLength={7} />
              </span>
              <ChevronDown className="size-3 opacity-50" />
            </Button>
          </ModelSelectorDropdownTrigger>
        </Details>
        <ModelSelectorDropdownContent
          sheetTitle="Working directory"
          side="top"
          className={places.some((place) => placeName(place).length > LONG_NAME) ? "w-[26rem]" : "w-96"}
          sideOffset={8}
          defaultHighlight={query ? undefined : value(selected)}
          onInteractOutside={(event) => {
            if (event.target instanceof Element && event.target.closest("[data-preview-controls]")) event.preventDefault();
          }}
        >
          <ModelSelectorDropdownInput
            placeholder="Search folders and machines…"
            aria-label="Search folders and machines"
            value={search}
            onValueChange={setSearch}
            onKeyDown={(event) => {
              if (event.key === "Tab" && example.id === "repos") event.stopPropagation();
              setKeyboard(["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key));
            }}
            onBlur={() => setKeyboard(false)}
            autoFocus={typeof window !== "undefined" && !window.matchMedia("(pointer: coarse)").matches}
          />
          <ModelSelectorDropdownList onPointerMove={() => setKeyboard(false)} className="max-h-[clamp(8rem,calc(100dvh-20rem),22rem)] max-md:[&_[cmdk-item]]:h-10">
            <ModelSelectorDropdownEmpty className="space-y-1 px-4 py-5 text-sm">
              <p>No folders or machines found</p>
              <button type="button" className="cursor-pointer text-xs text-muted-foreground underline underline-offset-4" onMouseDown={(event) => event.preventDefault()} onClick={() => setSearch("")}>Clear search</button>
            </ModelSelectorDropdownEmpty>
            {personal.length > 0 && (
              <ModelSelectorDropdownGroup heading={places.length > 1 ? "Your machines" : undefined}>
                {rows(personal)}
              </ModelSelectorDropdownGroup>
            )}
            {team.length > 0 && <ModelSelectorDropdownGroup heading="Team machines">{rows(team)}</ModelSelectorDropdownGroup>}
            {offline.length > 0 && (
              <ModelSelectorDropdownGroup heading={search ? "Offline" : undefined}>
                {!search && (
                  <ModelSelectorDropdownItem
                    showCheckIcon={false}
                    className="gap-1 pl-1.5 text-xs font-medium text-muted-foreground"
                    value="offline"
                    aria-expanded={expanded}
                    onSelect={() => setExpanded(!expanded)}
                  >
                    <ChevronRight className={cn("size-3.5", expanded && "rotate-90")} />
                    Offline ({offline.length})
                  </ModelSelectorDropdownItem>
                )}
                {(expanded || search) && rows(offline)}
              </ModelSelectorDropdownGroup>
            )}
          </ModelSelectorDropdownList>
          <div className="mt-1 border-t px-1 pt-1">
            <Button
              variant="ghost" size="sm"
              className="w-full justify-start gap-2 px-2 text-muted-foreground max-md:min-h-10"
              onClick={() => { closeMenu(); setManaging(true); }}
            >
              <Settings2 /> Manage machines
            </Button>
          </div>
        </ModelSelectorDropdownContent>
      </ModelSelectorDropdown>
      <TitledDialog open={managing} onClose={() => setManaging(false)} title="Manage machines" description="Personal settings preview. Changes are disabled in the playground." size="sm">
        <MachineList places={places} />
      </TitledDialog>
      {status && (
        <ConfirmDialog
          open
          size="sm"
          title={status.setup === "failed" ? `Setup failed on ${status.machine}` : `Setting up ${status.machine}`}
          description={status.setup === "failed" ? "The connection dropped while cloning web. Try again." : "Cloning web into your workspace…"}
          cancel={{ label: "Close" }}
          confirm={{ label: "Retry", disabled: !!installing, visible: status.setup === "failed", onClick: () => { startSetup(status); setOpen(true); } }}
          onClose={() => setStatus(undefined)}
        />
      )}
    </>
  );
}
