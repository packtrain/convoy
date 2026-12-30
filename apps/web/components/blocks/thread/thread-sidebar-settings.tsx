"use client";

import { useId, useState } from "react";
import { Settings, Clock, CalendarPlus, Layers, ListChecks, PanelLeftClose, Share2, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  SheetMenu,
  SheetMenuItem,
  SheetMenuLabel,
  SheetMenuRadioGroup,
  SheetMenuRadioItem,
  SheetMenuSeparator,
} from "@/components/blocks/mobile/mobile-sheet-menu";
import { THREAD_LIST_TOGGLE_HOTKEY } from "@/lib/browser/hotkeys";
import { MenuShortcut } from "@/components/blocks/tasks/task-action-menu-items";
import { Switch } from "@/components/ui/switch";
import type { ThreadSortBy } from "@/convex/lib/contracts/validators";
import type { ThreadSidebarView } from "@/lib/threads/hooks/use-sidebar-view-threads";

/** The views the settings menu opens, in menu order (OS-1576, OS-2513). */
export const THREAD_SIDEBAR_VIEWS: Record<
  ThreadSidebarView,
  { icon: LucideIcon; label: string; emptyTitle: string; emptyDescription: string }
> = {
  shared: {
    icon: Share2,
    label: "Shared threads",
    emptyTitle: "No shared threads",
    emptyDescription: "Threads you share with your workspace appear here.",
  },
  background: {
    icon: Layers,
    label: "Background threads",
    emptyTitle: "No background threads",
    emptyDescription: "Guide runs, checks runs, and background threads from automations appear here.",
  },
};

const SORT_OPTIONS: {
  value: ThreadSortBy;
  label: string;
  icon: typeof Clock;
}[] = [
  { value: "lastActivity", label: "Last activity", icon: Clock },
  { value: "created", label: "Created", icon: CalendarPlus },
];

interface ThreadSidebarSettingsProps {
  sortBy: ThreadSortBy;
  compactLayout: boolean;
  groupDone: boolean;
  showOfflineClis: boolean;
  onSortByChange: (sortBy: ThreadSortBy) => void;
  onCompactLayoutChange: (compact: boolean) => void;
  onGroupDoneChange: (group: boolean) => void;
  onShowOfflineClisChange: (show: boolean) => void;
  /**
   * Enables the "Select multiple" entry (OS-1249). Only the desktop sidebar
   * provides it; the shared mobile panel omits it so mobile has no multiselect.
   */
  onEnableMultiSelect?: () => void;
  /**
   * Opens a separate view, Shared or Background threads. Desktop sidebar
   * only, like multiselect; the mobile panel omits it.
   */
  onOpenView?: (view: ThreadSidebarView) => void;
  /** Collapses the thread list (desktop only; the mobile panel omits it). */
  onHideList?: () => void;
}

export function ThreadSidebarSettings({
  sortBy,
  compactLayout,
  groupDone,
  showOfflineClis,
  onSortByChange,
  onCompactLayoutChange,
  onGroupDoneChange,
  onShowOfflineClisChange,
  onEnableMultiSelect,
  onOpenView,
  onHideList,
}: ThreadSidebarSettingsProps) {
  const compactLayoutId = useId();
  const groupDoneId = useId();
  const showOfflineClisId = useId();
  // Controlled so a pick closes the mobile drawer, which never closes itself (OS-3110).
  const [open, setOpen] = useState(false);
  const pick = (action: () => void) => () => {
    setOpen(false);
    action();
  };
  return (
    <SheetMenu
      open={open}
      onOpenChange={setOpen}
      title="Thread list settings"
      description="Layout, sort order, and thread views"
      align="end"
      contentClassName="w-52"
      trigger={
        <Button variant="ghost" size="icon-sm" aria-label="Thread list settings">
          <Settings />
        </Button>
      }
    >
      {onHideList && (
        <>
          <SheetMenuItem className="cursor-pointer" onClick={pick(onHideList)}>
            <PanelLeftClose className="size-4" />
            Hide thread list
            <MenuShortcut hotkey={THREAD_LIST_TOGGLE_HOTKEY} />
          </SheetMenuItem>
          <SheetMenuSeparator />
        </>
      )}
      <div className="flex items-center justify-between px-2 py-1.5 text-sm max-md:px-3 max-md:py-2.5">
        <label htmlFor={compactLayoutId} className="cursor-pointer">Compact layout</label>
        <Switch
          id={compactLayoutId}
          size="sm"
          checked={compactLayout}
          onCheckedChange={onCompactLayoutChange}
        />
      </div>
      <div className="flex items-center justify-between px-2 py-1.5 text-sm max-md:px-3 max-md:py-2.5">
        <label htmlFor={groupDoneId} className="cursor-pointer">Group done threads</label>
        <Switch
          id={groupDoneId}
          size="sm"
          checked={groupDone}
          onCheckedChange={onGroupDoneChange}
        />
      </div>
      <div className="flex items-center justify-between px-2 py-1.5 text-sm max-md:px-3 max-md:py-2.5">
        <label htmlFor={showOfflineClisId} className="cursor-pointer">Show offline CLIs</label>
        <Switch
          id={showOfflineClisId}
          size="sm"
          checked={showOfflineClis}
          onCheckedChange={onShowOfflineClisChange}
        />
      </div>
      <SheetMenuSeparator />

      <SheetMenuLabel className="text-xs text-muted-foreground">
        Sort by
      </SheetMenuLabel>
      <SheetMenuRadioGroup
        value={sortBy}
        onValueChange={(value) => {
          setOpen(false);
          onSortByChange(value as ThreadSortBy);
        }}
      >
        {SORT_OPTIONS.map((option) => (
          <SheetMenuRadioItem key={option.value} value={option.value}>
            <option.icon className="size-4" />
            {option.label}
          </SheetMenuRadioItem>
        ))}
      </SheetMenuRadioGroup>

      {(onEnableMultiSelect || onOpenView) && (
        <SheetMenuSeparator />
      )}
      {onOpenView &&
        (Object.keys(THREAD_SIDEBAR_VIEWS) as ThreadSidebarView[]).map((view) => {
          const { icon: Icon, label } = THREAD_SIDEBAR_VIEWS[view];
          return (
            <SheetMenuItem
              key={view}
              role="menuitem"
              className="cursor-pointer"
              onClick={pick(() => onOpenView(view))}
            >
              <Icon className="size-4" />
              {label}
            </SheetMenuItem>
          );
        })}
      {onEnableMultiSelect && (
        <SheetMenuItem
          className="cursor-pointer"
          onClick={pick(onEnableMultiSelect)}
        >
          <ListChecks className="size-4" />
          Select multiple
        </SheetMenuItem>
      )}
    </SheetMenu>
  );
}
