"use client";

import { useId, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { closestCenter, DndContext, DragOverlay, MouseSensor, TouchSensor, useSensor, useSensors, type CollisionDetection } from "@dnd-kit/core";
import { restrictToParentElement } from "@dnd-kit/modifiers";
import { arrayMove, rectSortingStrategy, SortableContext, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Id } from "@/convex/_generated/dataModel";
import { MAX_PINNED_PROJECTS } from "@/lib/projects/pinned-projects";
import { AppLink, type RouteTarget } from "@/lib/navigation";
import { useLastPages } from "@/lib/routing/last-page";
import { cn } from "@/lib/utils";
import { InitialsTile } from "../initials-tile";
import { projectTasksTarget } from "../nav-projects-route-state";
import { LAST_COUNT_KEY, useMovePin, usePinnedProjects, type PinnedProject } from "./use-pinned-projects";

/** How far outside the grid a drop still counts. */
const DROP_MARGIN = 24;

const collisionDetection: CollisionDetection = (args) => {
  const grid = args.droppableContainers[0]?.node.current?.parentElement?.getBoundingClientRect();
  const pointer = args.pointerCoordinates;
  if (
    grid &&
    pointer &&
    (pointer.x < grid.left - DROP_MARGIN || pointer.x > grid.right + DROP_MARGIN || pointer.y < grid.top - DROP_MARGIN || pointer.y > grid.bottom + DROP_MARGIN)
  ) {
    return [];
  }
  return closestCenter(args);
};

// The grid announces positions itself, with project names instead of IDs.
const silent = () => undefined;
const SILENT_ANNOUNCEMENTS = { onDragStart: silent, onDragOver: silent, onDragEnd: silent, onDragCancel: silent };

/** Releasing a drag ends in a click on the tile, even after Escape. It must not open the project. */
function ignoreClickOfThisPress() {
  const ignore = (event: MouseEvent) => {
    // A click without `detail` comes from the keyboard.
    if (event.detail === 0) return;
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("click", ignore, true);
  window.addEventListener("pointerdown", () => window.removeEventListener("click", ignore, true), { capture: true, once: true });
}

// The padding puts the first avatar in line with the switcher's and the icons of the rows below.
const ROOT_CLASS = "shrink-0 px-3 pb-4 group-data-[collapsible=icon]:px-2 max-md:px-2.5";
const GRID_CLASS = "grid grid-cols-[repeat(auto-fill,28px)] justify-between gap-1 max-md:grid-cols-[repeat(auto-fill,36px)] group-data-[collapsible=icon]:grid-cols-1";

// Runs while the browser parses the server's HTML, long before React can read the count.
const SHOW_LAST_COUNT = `try {
  const root = document.currentScript.previousElementSibling;
  const count = Number(localStorage.getItem(${JSON.stringify(LAST_COUNT_KEY)})) || 0;
  for (const tile of [...root.firstElementChild.children].slice(0, count)) root.hidden = tile.hidden = false;
} catch {}`;

/** One placeholder per pin. The server doesn't know the count, so it sends them all hidden with a script that shows the right number. */
function PinPlaceholders({ count }: { count: number | undefined }) {
  const isHidden = count === undefined;
  return (
    <>
      <div className={ROOT_CLASS} hidden={isHidden} suppressHydrationWarning>
        <div className={GRID_CLASS}>
          {Array.from({ length: Math.min(count ?? MAX_PINNED_PROJECTS, MAX_PINNED_PROJECTS) }, (_, index) => (
            <div key={index} data-testid="pin-skeleton" className="grid aspect-square place-items-center" hidden={isHidden} suppressHydrationWarning>
              <Skeleton className="size-5 rounded-[5px] max-md:size-6" />
            </div>
          ))}
        </div>
      </div>
      {isHidden ? <script dangerouslySetInnerHTML={{ __html: SHOW_LAST_COUNT }} /> : null}
    </>
  );
}

/**
 * The user's pinned projects, across organizations (docs/specs/project-pins.md).
 * `isLoading` while the rest of the sidebar shows placeholders, so everything appears together.
 */
export function PinnedProjects({ currentProjectId, isLoading }: { currentProjectId: Id<"projects"> | undefined; isLoading: boolean }) {
  const { pins, count, canMove } = usePinnedProjects();
  const lastPage = useLastPages();
  const movePin = useMovePin();
  const hintId = useId();
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [movedId, setMovedId] = useState<string | null>(null);
  const sensors = useSensors(
    // Keep plain clicks from starting a drag.
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    // Long-press lifts on touch, as on the Board, so a swipe still scrolls the menu.
    useSensor(TouchSensor, { activationConstraint: { delay: 400, tolerance: 10 } })
  );
  if (count === 0) return null;
  if (isLoading || count === undefined || pins.length === 0) return <PinPlaceholders count={count} />;

  const moveTo = (from: number, to: number) => {
    if (!canMove || from === to || !pins[from] || !pins[to]) return;
    movePin(pins[from]._id, arrayMove(pins, from, to)[to + 1]?._id ?? null);
    setMovedId(pins[from]._id);
  };
  const indexOf = (id: string | number | undefined) => pins.findIndex((pin) => pin._id === id);
  const dragged = pins[indexOf(draggedId ?? undefined)];
  // Read from the shown order, so a move that fails to save announces the old place again.
  const moved = indexOf(movedId ?? undefined);

  return (
    <div className={ROOT_CLASS}>
      <DndContext
        sensors={sensors}
        collisionDetection={collisionDetection}
        modifiers={[restrictToParentElement]}
        accessibility={{ announcements: SILENT_ANNOUNCEMENTS }}
        onDragStart={({ active }) => {
          setDraggedId(String(active.id));
          ignoreClickOfThisPress();
        }}
        onDragEnd={({ active, over }) => {
          setDraggedId(null);
          moveTo(indexOf(active.id), indexOf(over?.id));
        }}
        onDragCancel={() => setDraggedId(null)}
      >
        <SortableContext items={pins.map((pin) => pin._id)} strategy={rectSortingStrategy}>
          <div role="group" aria-label="Pinned workspaces" className={GRID_CLASS}>
            {pins.map((pin, index) => (
              <PinTile
                key={pin._id}
                pin={pin}
                target={lastPage(pin) ?? projectTasksTarget(pin.organizationSlug, pin)}
                isCurrent={pin._id === currentProjectId}
                canMove={canMove}
                isSorting={draggedId !== null}
                hintId={hintId}
                onStep={(step) => moveTo(index, index + step)}
              />
            ))}
          </div>
        </SortableContext>
        {createPortal(
          <DragOverlay>
            {dragged ? (
              <div className="grid size-full cursor-grabbing place-items-center rounded-md border bg-sidebar shadow-md">
                <PinInitials pin={dragged} />
              </div>
            ) : null}
          </DragOverlay>,
          document.body
        )}
      </DndContext>
      <span id={hintId} hidden>
        Drag, or press Alt with the left or right arrow, to reorder.
      </span>
      <span role="status" className="sr-only">
        {pins[moved] ? `${pins[moved].name} is in position ${moved + 1} of ${pins.length}.` : null}
      </span>
    </div>
  );
}

function PinInitials({ pin }: { pin: PinnedProject }) {
  // Phones keep tiles big enough to tap.
  return <InitialsTile color={pin.color} initials={pin.alias.slice(0, 2)} className="max-md:size-6 max-md:text-[10px]" />;
}

function PinTile({
  pin,
  target,
  isCurrent,
  canMove,
  isSorting,
  hintId,
  onStep,
}: {
  pin: PinnedProject;
  target: RouteTarget;
  isCurrent: boolean;
  canMove: boolean;
  isSorting: boolean;
  hintId: string;
  onStep: (step: -1 | 1) => void;
}) {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: pin._id, disabled: !canMove });
  const label = `${pin.name} · ${pin.organizationName}`;
  const handleKeyDown = (event: KeyboardEvent<HTMLAnchorElement>) => {
    if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
    // Alt+← is also the browser's Back.
    event.preventDefault();
    const tile = event.currentTarget;
    onStep(event.key === "ArrowLeft" ? -1 : 1);
    // Moving the node in the DOM can drop its focus.
    requestAnimationFrame(() => tile.focus());
  };

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <AppLink
          ref={setNodeRef}
          href={target}
          draggable={false}
          aria-label={label}
          aria-current={isCurrent || undefined}
          aria-describedby={hintId}
          style={{ transform: CSS.Translate.toString(transform), transition }}
          className={cn(
            "grid aspect-square cursor-pointer place-items-center rounded-md border border-transparent outline-hidden select-none [-webkit-touch-callout:none] hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-inset",
            isCurrent && "bg-sidebar-accent",
            // The dragged tile is in the overlay; its own place shows where it would land.
            isDragging && "border-dashed border-muted-foreground bg-sidebar-accent *:invisible"
          )}
          onKeyDown={handleKeyDown}
          {...listeners}
        >
          <PinInitials pin={pin} />
        </AppLink>
      </TooltipTrigger>
      {isSorting ? null : <TooltipContent side="bottom">{label}</TooltipContent>}
    </Tooltip>
  );
}
