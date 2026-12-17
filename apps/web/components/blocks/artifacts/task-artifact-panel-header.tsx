"use client";

import {
  ChevronLeft,
  Download,
  FileCode2,
  FilePenLine,
  FileText,
  FoldHorizontal,
  Maximize2,
  MessageSquareText,
  Minimize2,
  UnfoldHorizontal,
  X,
} from "lucide-react";
import { Spinner } from "@/components/custom/spinner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { TooltipExt } from "@/components/custom/tooltip-ext";
import { AppLink, type RouteTarget } from "@/lib/navigation";
import {
  UNTITLED_ARTIFACT_NAME,
  useArtifactNameAutosave,
  type UseArtifactNameAutosaveArgs,
} from "@/lib/artifacts/hooks/use-artifact-name-autosave";
import { cn } from "@/lib/utils";
import type { Id } from "@/convex/_generated/dataModel";

/** The artifact panel's header: the name, which autosaves, its save status, and the panel's actions. */
export function TaskArtifactPanelHeader({
  artifact,
  onUpdateArtifact,
  disabled,
  isHtml,
  isSourceMode,
  onToggleSourceMode,
  showWidthToggle,
  isFullWidth,
  onToggleFullWidth,
  fullPage,
  fullPageHref,
  backTarget,
  onDownload,
  onDownloadPdf,
  showCommentsToggle,
  isCommentsOpen,
  onToggleComments,
  rootCommentCount,
  onClose,
  taskBreadcrumb,
  taskRefId,
}: Omit<UseArtifactNameAutosaveArgs, "artifact"> & {
  artifact: UseArtifactNameAutosaveArgs["artifact"] & { taskId?: Id<"tasks"> };
  isHtml: boolean;
  isSourceMode: boolean;
  onToggleSourceMode: () => void;
  showWidthToggle: boolean;
  isFullWidth: boolean;
  onToggleFullWidth: () => void;
  fullPage: boolean;
  fullPageHref: string | null;
  backTarget?: RouteTarget;
  onDownload: () => void;
  onDownloadPdf: () => void;
  showCommentsToggle: boolean;
  isCommentsOpen: boolean;
  onToggleComments: () => void;
  rootCommentCount: number;
  onClose: () => void;
  taskBreadcrumb: RouteTarget | null;
  taskRefId?: string;
}) {
  const { nameInputValue, setNameInputValue, saveState, saveStatusText } = useArtifactNameAutosave({ artifact, onUpdateArtifact, disabled });
  // A project artifact's page came from the Artifacts page (docs/specs/project-artifacts.md#artifacts-page).
  const backLabel = artifact.taskId ? "Back to task" : "Back to artifacts";

  return (
    <div className="flex items-center justify-between border-b border-border px-4 py-1">
      {/* Baseline alignment keeps the task ref's text level with the name input's. */}
      <div className="flex min-w-0 flex-1 items-baseline gap-2 pr-2">
        <FileText className="size-4 self-center text-muted-foreground" />
        <input
          type="text"
          value={nameInputValue}
          onChange={(event) => setNameInputValue(event.target.value)}
          disabled={disabled}
          placeholder={UNTITLED_ARTIFACT_NAME}
          className={cn(
            "h-8 min-w-0 bg-transparent text-sm font-medium text-foreground outline-none placeholder:text-muted-foreground",
            // The input hugs the name so the task ref sits right after it.
            taskBreadcrumb ? "field-sizing-content" : "flex-1"
          )}
          aria-label="Artifact name"
        />
        {taskBreadcrumb ? (
          <>
            <ChevronLeft aria-hidden className="size-3.5 shrink-0 self-center text-muted-foreground" />
            <AppLink
              href={taskBreadcrumb}
              className="shrink-0 text-sm font-medium text-muted-foreground hover:text-foreground"
            >
              {taskRefId}
            </AppLink>
          </>
        ) : null}
      </div>
      <div className="flex items-center gap-1">
        <div
          aria-live="polite"
          className="w-18 py-2 text-xs text-muted-foreground"
          role="status"
        >
          {/* No spinner slot for the read-only cue, so it gets the whole cell. */}
          {disabled ? (
            <span className="block truncate text-right">Read-only</span>
          ) : (
            <div className="grid grid-cols-[12px_minmax(0,1fr)] items-center gap-1.5">
              <span className="flex size-3 items-center justify-center">
                {saveState === "saving" ? (
                  <Spinner className="size-3" />
                ) : null}
              </span>
              <span className="truncate">{saveStatusText}</span>
            </div>
          )}
        </div>
        {!isHtml ? (
          <>
            <TooltipExt content={isSourceMode ? "Rich text" : "Markdown source"}>
              <Button
                variant="ghost"
                size="icon-sm"
                className="cursor-pointer"
                onClick={onToggleSourceMode}
                aria-label={isSourceMode ? "Rich text" : "Markdown source"}
              >
                {isSourceMode ? <FilePenLine /> : <FileCode2 />}
              </Button>
            </TooltipExt>
            {showWidthToggle && <TooltipExt content={isFullWidth ? "Narrow width" : "Full width"}>
              <Button
                variant="ghost"
                size="icon-sm"
                className="cursor-pointer"
                onClick={onToggleFullWidth}
                aria-label={isFullWidth ? "Narrow width" : "Full width"}
              >
                {isFullWidth ? <FoldHorizontal /> : <UnfoldHorizontal />}
              </Button>
            </TooltipExt>}
          </>
        ) : null}
        {!fullPage && fullPageHref ? (
          <TooltipExt content="Open full page">
            <Button
              variant="ghost"
              size="icon-sm"
              className="cursor-pointer"
              asChild
              aria-label="Open full page"
            >
              <a href={fullPageHref} target="_blank" rel="noopener noreferrer">
                <Maximize2 />
              </a>
            </Button>
          </TooltipExt>
        ) : null}
        {fullPage && backTarget ? (
          <TooltipExt content={backLabel}>
            <Button
              variant="ghost"
              size="icon-sm"
              className="cursor-pointer"
              asChild
              aria-label={backLabel}
            >
              <AppLink href={backTarget}>
                <Minimize2 />
              </AppLink>
            </Button>
          </TooltipExt>
        ) : null}
        {/* PDF goes through the print dialog (docs/specs/task-artifacts.md#download-as-pdf). */}
        <DropdownMenu>
          <TooltipExt content="Download artifact">
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" className="cursor-pointer" aria-label="Download artifact">
                <Download />
              </Button>
            </DropdownMenuTrigger>
          </TooltipExt>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onDownload}>{isHtml ? "HTML" : "Markdown"}</DropdownMenuItem>
            <DropdownMenuItem onSelect={onDownloadPdf}>PDF</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {showCommentsToggle ? (
          <TooltipExt content={isCommentsOpen ? "Hide comments" : "Show comments"}>
            <Button
              variant="ghost"
              size="icon-sm"
              className={cn(
                "relative cursor-pointer",
                isCommentsOpen && "bg-accent text-foreground"
              )}
              onClick={onToggleComments}
              aria-label={isCommentsOpen ? "Hide comments" : "Show comments"}
            >
              <MessageSquareText />
              {rootCommentCount > 0 && (
                <span className="absolute -right-1 -top-1 flex h-4.5 min-w-4.5 items-center justify-center rounded-full border border-border bg-muted px-1 text-[10px] font-medium leading-none text-muted-foreground">
                  {rootCommentCount}
                </span>
              )}
            </Button>
          </TooltipExt>
        ) : null}
        {!fullPage && (
          <TooltipExt content="Close">
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={onClose}
              aria-label="Close artifact"
            >
              <X />
            </Button>
          </TooltipExt>
        )}
      </div>
    </div>
  );
}
