"use client";

import { GitPullRequest, PanelRight, Paperclip, Plus, SquareCheckBig } from "lucide-react";
import { useState } from "react";
import { PromptInputButton, usePromptInputAttachments } from "@/components/ai-elements/prompt-input";
import { SheetMenu, SheetMenuItem } from "@/components/blocks/mobile/mobile-sheet-menu";
import { DropdownMenuShortcut } from "@/components/ui/dropdown-menu";
import {
  THREAD_ATTACH_FILES_SHORTCUT,
  formatHotkeyForPlatformLabel,
} from "@/lib/browser/hotkeys";

interface ThreadAttachmentMenuProps {
  disabled?: boolean;
  attachTaskDisabled?: boolean;
  onAttachTask: () => void;
  /** Shown only when set: the host has a task open beside the composer. */
  onAttachOpenedTask?: () => void;
  /** Shown only when set: the GitHub integration is on and the composer has a project. */
  onAttachPullRequest?: () => void;
}

export function ThreadAttachmentMenu({
  disabled = false,
  attachTaskDisabled = false,
  onAttachTask,
  onAttachOpenedTask,
  onAttachPullRequest,
}: ThreadAttachmentMenuProps) {
  const { openFileDialog } = usePromptInputAttachments();

  const [open, setOpen] = useState(false);

  function select(action: () => void) {
    setOpen(false);
    action();
  }

  return (
    <SheetMenu
      open={open}
      onOpenChange={setOpen}
      title="Attach"
      description="Choose what to attach to your message."
      contentClassName="w-48"
      trigger={
        <PromptInputButton aria-label="Open attach menu" className="size-7" disabled={disabled} title="Attach">
          <Plus className="size-4" />
        </PromptInputButton>
      }
    >
      <SheetMenuItem onClick={() => select(openFileDialog)}>
        <Paperclip className="size-4" />
        <span className="min-w-0 flex-1 truncate pr-0 transition-[padding-right] group-hover/dropdown-menu-item:pr-12 group-focus/dropdown-menu-item:pr-12">
          Attach files or photos
        </span>
        <DropdownMenuShortcut className="pointer-events-none absolute max-md:hidden right-1.5 opacity-0 transition-opacity group-hover/dropdown-menu-item:opacity-100 group-focus/dropdown-menu-item:opacity-100">
          {formatHotkeyForPlatformLabel(THREAD_ATTACH_FILES_SHORTCUT)}
        </DropdownMenuShortcut>
      </SheetMenuItem>
      <SheetMenuItem onClick={() => select(onAttachTask)} disabled={attachTaskDisabled}>
        <SquareCheckBig className="size-4" />
        <span className="min-w-0 flex-1 truncate">
          Attach task
        </span>
      </SheetMenuItem>
      {onAttachOpenedTask ? (
        <SheetMenuItem onClick={() => select(onAttachOpenedTask)}>
          <PanelRight className="size-4" />
          <span className="min-w-0 flex-1 truncate">Attach opened task</span>
        </SheetMenuItem>
      ) : null}
      {onAttachPullRequest ? (
        <SheetMenuItem onClick={() => select(onAttachPullRequest)}>
          <GitPullRequest className="size-4" />
          <span className="min-w-0 flex-1 truncate">Attach pull request</span>
        </SheetMenuItem>
      ) : null}
    </SheetMenu>
  );
}
