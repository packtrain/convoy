"use client";

import { useId, useState } from "react";
import { useMediaQuery } from "@/hooks/browser/use-media-query";
import { Check, CircleDashed, Ellipsis, Eye, ImageMinus, ImagePlus, LayoutGrid, SquareCheck, UserRound, X } from "lucide-react";
import { BoardColumn } from "@/components/blocks/board/board-column";
import { BoardLayout } from "@/components/blocks/board/board-layout";
import { ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuItem } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";

const columns = [
  {
    id: "Scheduled",
    color: "bg-teal-400",
    items: [
      { id: 145, name: "EP-003 · Snowball Ski Club", scene: 0 },
      { id: 143, name: "EP-004 · Seal Lagoon", scene: 1 },
      { id: 144, name: "EP-005 · Snowy Windmill", scene: 2 },
      { id: 147, name: "EP-006 · Frosty Forest", scene: 3 },
    ],
  },
  {
    id: "Published",
    color: "bg-green-500",
    items: [
      { id: 84, name: "EP-001 · Sunrise Valley", scene: 2 },
      { id: 96, name: "EP-002 · Midnight Pines", scene: 3 },
    ],
  },
  {
    id: "Awaiting Approval",
    color: "bg-orange-500",
    items: [
      { id: 92, name: "Render remaining Rainbow Valley masters", scene: 1 },
      { id: 93, name: "Check alternate casts until 09:00", scene: 0 },
      { id: 94, name: "Maintain narration and music inventory", scene: 3 },
    ],
  },
];

const skies = [
  ["#4d9fd6", "#ffdfbc", "#6282ae", "#244a70", "#102e4d"],
  ["#148eac", "#a3f6ed", "#449fa4", "#006878", "#053a50"],
  ["#f48170", "#ffe6aa", "#cf686c", "#873d60", "#452647"],
  ["#383487", "#ec9cbf", "#7568ac", "#433982", "#191b46"],
];

const sources = [
  { viewBox: "88 0 144 180", ratio: "4 / 5" },
  { viewBox: "0 26 320 128", ratio: "5 / 2" },
  { viewBox: "0 0 320 180", ratio: "16 / 9" },
  { viewBox: "70 0 180 180", ratio: "1 / 1" },
];

function Frame({ scene, original = false }: { scene: number; original?: boolean }) {
  const gradient = useId();
  const [sky, horizon, ridge, hill, pine] = skies[scene];
  return (
    <svg
      viewBox={sources[scene].viewBox}
      preserveAspectRatio="xMidYMid slice"
      className="block w-full overflow-hidden"
      style={{ aspectRatio: original ? sources[scene].ratio : "16 / 9" }}
      aria-hidden
    >
      <defs>
        <linearGradient id={gradient} x2="0%" y2="67%">
          <stop stopColor={sky} />
          <stop offset="1" stopColor={horizon} />
        </linearGradient>
      </defs>
      <rect width="320" height="180" fill={`url(#${gradient})`} />
      <circle cx={scene % 2 ? 94 : 225} cy="55" r="29" fill="#fff2cf" />
      <path fill={ridge} d="M0 97 62 43 90 71 135 22 202 95 264 61 320 98V180H0Z" />
      <path fill="#fffaf3" d="M97 63 135 22 175 66 144 48 135 57 126 46ZM39 63 62 43 84 65 60 54Z" />
      <path fill={hill} d="M0 75Q140 168 320 74V180H0Z" />
      <path fill={scene === 1 ? sky : horizon} d="M0 150Q150 130 320 108V180H0Z" />
      <path fill={pine} d="M0 123Q75 126 202 180H0ZM185 180Q270 136 320 140V180Z" />
      {[3, 22, 45, 63, 79, 282, 305, 319].map((x, i) => (
        <path
          key={x}
          transform={`translate(${x} 156) scale(${[1, 1.4, 0.85, 0.6, 0.45, 0.74, 1.24, 0.96][i]})`}
          fill={pine}
          d="M0 -84 13 -48 7 -50 20 -20 12 -23 25 0H-25L-12 -23 -20 -20 -7 -50 -13 -48Z"
        />
      ))}
    </svg>
  );
}

const iconButton = "inline-flex size-8 shrink-0 items-center justify-center rounded-md hover:bg-muted";

export default function TaskCoversPage() {
  const [task, select] = useState(columns[0].items[0]);
  const [open, setOpen] = useState(true);
  const narrow = useMediaQuery("(max-width: 1023px)");
  const [drawer, setDrawer] = useState(false);
  const [covers, setCovers] = useState<Record<number, number | undefined>>({ 145: 0, 143: 1, 84: 2, 96: 3 });
  const cover = covers[task.id];

  function change(scene?: number) {
    setCovers((prev) => ({ ...prev, [task.id]: scene }));
    setDrawer(false);
  }

  const details = (
    <div className="h-full overflow-auto">
      <div className="flex h-12 items-center gap-2 border-b px-3 text-muted-foreground">
        <SquareCheck size={15} /> VC-{task.id}
        <div className="flex-1" />
        {cover !== undefined && (
          <DropdownMenu>
            <DropdownMenuTrigger className={iconButton} aria-label="Task actions">
              <Ellipsis size={18} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-40">
              <DropdownMenuItem onSelect={() => change()}>
                <ImageMinus />
                Remove cover
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <button className={iconButton} aria-label="Close task" onClick={() => (narrow ? setDrawer(false) : setOpen(false))}>
          <X size={16} />
        </button>
      </div>
      <div className="space-y-4 p-5">
        <h2 className="text-lg font-semibold">{task.name}</h2>
        <h3 className="font-medium">Resources</h3>
        {["poster", "alternate", "still"].map((name, index) => {
          const scene = (task.scene + index) % skies.length;
          const current = cover === scene;
          const label = current ? "Remove cover" : "Set as cover";
          const Icon = current ? ImageMinus : ImagePlus;
          const apply = () => change(current ? undefined : scene);
          return (
            <ContextMenu key={name}>
              <ContextMenuTrigger asChild>
                <div className="flex items-center gap-3">
                  <div className="w-24 overflow-hidden rounded-md">
                    <Frame scene={scene} original />
                  </div>
                  <div className="flex-1">
                    {name}.png
                    {current && (
                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        <Check size={13} />
                        Cover
                      </span>
                    )}
                  </div>
                  <DropdownMenu>
                    <DropdownMenuTrigger className={iconButton} aria-label={`Actions for ${name}.png`}>
                      <Ellipsis size={16} />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="min-w-40">
                      <DropdownMenuItem onSelect={apply}>
                        <Icon />
                        {label}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent>
                <ContextMenuItem onSelect={apply}>
                  <Icon />
                  {label}
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          );
        })}
        <p className="text-xs leading-5 text-muted-foreground">Right-click an image or open its menu to change the card cover.</p>
      </div>
    </div>
  );

  return (
    <main className="flex h-dvh bg-background text-sm text-foreground">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4 font-medium">
          <LayoutGrid size={16} /> Video Production
          <span className="ml-auto text-xs font-normal text-muted-foreground">Cover preview</span>
        </header>
        <div className="min-h-0 flex-1">
          <BoardLayout
            columns={columns}
            fillWidth
            renderColumn={(column) => (
              <BoardColumn
                key={column.id}
                column={{
                  ...column,
                  title: (
                    <span className="flex items-center gap-2">
                      <span className={`size-2.5 rounded-full ${column.color}`} />
                      {column.id}
                    </span>
                  ),
                }}
                getItemKey={(item) => String(item.id)}
                renderItem={(item) => {
                  const scene = covers[item.id];
                  return (
                    <button
                      onClick={() => {
                        select(item);
                        if (narrow) setDrawer(true);
                        else setOpen(true);
                      }}
                      className={`block w-full overflow-hidden rounded-xl border bg-card text-left shadow-sm hover:border-muted-foreground dark:bg-muted/40 ${open && item.id === task.id ? "lg:border-blue-500" : "border-border"}`}
                    >
                      {scene !== undefined && <Frame scene={scene} />}
                      <span className="block px-3 py-2.5 font-medium">{item.name}</span>
                      <span className="flex items-center gap-2 px-3 pb-3 text-xs text-muted-foreground">
                        <SquareCheck size={14} />
                        VC-{item.id}
                        <CircleDashed size={14} className="ml-auto" /> <Eye size={15} className="text-blue-500" />
                        <UserRound size={15} />
                      </span>
                    </button>
                  );
                }}
              />
            )}
          />
        </div>
      </div>
      {open && <aside className="hidden w-80 border-l lg:block">{details}</aside>}
      <Sheet open={narrow && drawer} onOpenChange={setDrawer}>
        <SheetContent aria-describedby={undefined} showCloseButton={false} className="p-0 text-sm">
          <SheetTitle className="sr-only">{task.name}</SheetTitle>
          {details}
        </SheetContent>
      </Sheet>
    </main>
  );
}
