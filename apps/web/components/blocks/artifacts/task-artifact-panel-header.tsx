"use client";

import {
  ChevronLeft,
  ChevronDown,
  Download,
  FileCode,
  FileCode2,
  FilePenLine,
  FileText,
  FoldHorizontal,
  FolderInput,
  History,
  Link2,
  Lock,
  Maximize2,
  MessageSquareText,
  Minimize2,
  MoreHorizontal,
  PanelRight,
  Pin,
  Trash2,
  UnfoldHorizontal,
  Users,
  X,
} from "lucide-react";
import { useRef, useState, type ComponentProps } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { showConvexErrorToast } from "@/lib/errors";
import { toast } from "@/lib/toast";
import { Spinner } from "@/components/custom/spinner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipExt } from "@/components/custom/tooltip-ext";
import { AppLink, useNavigation, type RouteTarget } from "@/lib/navigation";
import { MoveToFolderDialog } from "@/components/blocks/artifacts/artifact-move";
import { useArtifactOnlyInto } from "@/lib/artifacts/hooks/use-artifact-only-into";
import { DeleteArtifactDialog } from "@/components/blocks/artifacts/delete-artifact-dialog";
import { copyArtifactLink } from "@/lib/artifacts/share-link";
import { UNTITLED_ARTIFACT_NAME, type useArtifactNameAutosave } from "@/lib/artifacts/hooks/use-artifact-name-autosave";
import { useProjectArtifactPins, type ArtifactPin, type PinnableArtifact } from "@/lib/artifacts/hooks/use-artifact-pin";
import { cn } from "@/lib/utils";
import type { Doc, Id } from "@/convex/_generated/dataModel";

/** The artifact panel's header: the name, which autosaves, its save status, and the panel's actions. */
export function TaskArtifactPanelHeader({
  artifact,
  name,
  autoFocusName,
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
  isHistoryOpen,
  onToggleHistory,
  onFocusHistory,
  isViewingVersion,
  rootCommentCount,
  onClose,
  taskBreadcrumb,
  folder,
  taskRefId,
  isDetailsOpen = false,
  onToggleDetails,
}: {
  artifact: PinnableArtifact & { name: string; projectId: Id<"projects">; folderId?: Id<"artifactFolders">; createdBy: Id<"users"> };
  /** The panel's name autosave, shared with the title above a project artifact's doc. */
  name: ReturnType<typeof useArtifactNameAutosave>;
  autoFocusName: boolean;
  disabled: boolean;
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
  isHistoryOpen: boolean;
  onToggleHistory: () => void;
  /** Takes focus into the rail the menu just opened: left on the trigger, its tooltip would cover the rail's Compare. */
  onFocusHistory: () => void;
  /** An earlier version is on screen: source mode and Download would act on the hidden current doc. */
  isViewingVersion: boolean;
  rootCommentCount: number;
  onClose: () => void;
  taskBreadcrumb: RouteTarget | null;
  /** A project artifact's folder, which the breadcrumb then opens. */
  folder?: Pick<Doc<"artifactFolders">, "name" | "visibility">;
  taskRefId?: string;
  isDetailsOpen?: boolean;
  /** Shows the Details button, for a host with a details sidebar. */
  onToggleDetails?: () => void;
}) {
  const { nameInputValue, setNameInputValue, saveState, saveStatusText } = name;
  const navigation = useNavigation();
  const [isDeleting, setIsDeleting] = useState(false);
  const [moveTarget, setMoveTarget] = useState<ComponentProps<typeof MoveToFolderDialog>["items"] | null>(null);
  const historyOpening = useRef(false);
  // Members move and delete project artifacts here; a task artifact's are on its task (docs/specs/project-artifacts.md#artifacts-page).
  const canManage = !disabled && !artifact.taskId;
  // Else an artifact that leaves the project and returns would reopen its old picker.
  if (moveTarget && !canManage) setMoveTarget(null);
  const pinFor = useProjectArtifactPins(artifact.projectId, { canEdit: !disabled });
  const pin = pinFor?.(artifact) ?? null;
  const onlyInto = useArtifactOnlyInto();
  // A private project artifact keeps the pin's slot, disabled, so the header doesn't shift on a switch.
  const showDisabledPin = pinFor !== null && !artifact.taskId && artifact.visibility === "private";
  // Phones have no room for a project artifact's breadcrumb, so an arrow takes the type icon's place.
  const showPhoneBack = taskBreadcrumb !== null && !taskRefId;
  const TypeIcon = isHtml ? FileCode : FileText;

  return (
    <div className="flex items-center justify-between border-b border-border px-4 py-1">
      {/* The input's bottom padding lifts the shared text baseline 1px to center it with the icons. */}
      <div className="flex min-w-0 flex-1 items-baseline gap-2 pr-2">
        {showPhoneBack ? (
          <Button variant="ghost" size="icon-sm" className="-ml-2 shrink-0 self-center text-muted-foreground md:hidden" asChild>
            <AppLink href={taskBreadcrumb} aria-label={`Back to ${folder?.name ?? "Artifacts"}`}>
              <ChevronLeft />
            </AppLink>
          </Button>
        ) : null}
        <TypeIcon className={cn("size-4 shrink-0 self-center text-muted-foreground", showPhoneBack && "max-md:hidden")} />
        <input
          type="text"
          autoFocus={autoFocusName}
          value={nameInputValue}
          onChange={(event) => setNameInputValue(event.target.value)}
          disabled={disabled}
          placeholder={UNTITLED_ARTIFACT_NAME}
          className={cn(
            // A floor, so a narrow header never squeezes the name to nothing.
            "h-8 min-w-20 bg-transparent pb-0.5 text-sm font-medium text-ellipsis text-foreground outline-none placeholder:text-muted-foreground",
            // The input hugs the name so the breadcrumb sits right after it; the project one hides on phones.
            taskRefId ? "field-sizing-content" : taskBreadcrumb ? "flex-1 md:flex-none md:field-sizing-content" : "flex-1"
          )}
          aria-label="Artifact name"
        />
        {taskBreadcrumb ? (
          <>
            <ChevronLeft aria-hidden className={cn("size-3.5 shrink-0 self-center text-muted-foreground", !taskRefId && "max-md:hidden")} />
            <AppLink
              href={taskBreadcrumb}
              title={folder?.name}
              className={cn("max-w-48 shrink-0 truncate text-sm font-medium text-muted-foreground hover:text-foreground", !taskRefId && "max-md:hidden")}
            >
              {taskRefId ?? folder?.name ?? "Artifacts"}
            </AppLink>
          </>
        ) : null}
      </div>
      <div className="flex items-center gap-1">
        <div
          aria-live="polite"
          // Phones give the idle slot's width to the name.
          className={cn("w-18 py-2 text-xs text-muted-foreground", !disabled && saveState === "idle" && "max-md:hidden")}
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
        {!disabled && !artifact.taskId && artifact.visibility ? (
          <ArtifactVisibilityMenu
            artifactId={artifact._id}
            visibility={artifact.visibility}
            ownerId={artifact.createdBy}
            isPinned={pin?.isPinned ?? false}
            isInPrivateFolder={folder?.visibility === "private"}
          />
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
        {/* A task artifact's page shrinks back into its panel; a project artifact's way back is its breadcrumb. */}
        {fullPage && backTarget && artifact.taskId ? (
          <TooltipExt content="Back to task">
            <Button
              variant="ghost"
              size="icon-sm"
              className="cursor-pointer"
              asChild
              aria-label="Back to task"
            >
              <AppLink href={backTarget}>
                <Minimize2 />
              </AppLink>
            </Button>
          </TooltipExt>
        ) : null}
        {pin ? (
          <ArtifactPinButton pin={pin} />
        ) : showDisabledPin ? (
          // aria-disabled keeps it focusable, so the reason reaches the keyboard too.
          <TooltipExt content="Only Team artifacts can be pinned">
            <Button variant="ghost" size="icon-sm" aria-disabled="true" aria-label="Pin to sidebar" className="cursor-not-allowed opacity-50 hover:bg-transparent">
              <Pin />
            </Button>
          </TooltipExt>
        ) : null}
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
        {onToggleDetails ? (
          <TooltipExt content={isDetailsOpen ? "Hide details" : "Show details"}>
            <Button
              variant="ghost"
              size="icon-sm"
              className={cn("cursor-pointer", isDetailsOpen && "bg-accent text-foreground")}
              onClick={onToggleDetails}
              aria-label={isDetailsOpen ? "Hide details" : "Show details"}
              aria-pressed={isDetailsOpen}
            >
              <PanelRight />
            </Button>
          </TooltipExt>
        ) : null}
        <DropdownMenu
          onOpenChange={(open) => {
            if (open) historyOpening.current = false;
          }}
        >
          <TooltipExt content="More actions">
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" className="cursor-pointer" aria-label="More actions">
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
          </TooltipExt>
          <DropdownMenuContent align="end" className="w-52" onCloseAutoFocus={(event) => {
              // Radix calls this twice on close; the flag lasts until the menu opens again.
              if (!historyOpening.current) return;
              event.preventDefault();
              onFocusHistory();
            }}
          >
            {!isHtml && !isViewingVersion ? (
              <DropdownMenuItem onSelect={onToggleSourceMode}>
                {isSourceMode ? <FilePenLine /> : <FileCode2 />}
                {isSourceMode ? "Rich text" : "Markdown source"}
              </DropdownMenuItem>
            ) : null}
            {showWidthToggle && !isHtml && !isViewingVersion ? (
              <DropdownMenuItem onSelect={onToggleFullWidth}>
                {isFullWidth ? <FoldHorizontal /> : <UnfoldHorizontal />}
                {isFullWidth ? "Narrow width" : "Full width"}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              onSelect={() => {
                historyOpening.current = !isHistoryOpen;
                onToggleHistory();
              }}
            >
              <History />
              {isHistoryOpen ? "Hide version history" : "Version history"}
            </DropdownMenuItem>
            {/* PDF goes through the print dialog (docs/specs/task-artifacts.md#download-as-pdf). */}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger disabled={isViewingVersion}>
                <Download />
                Download
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuItem onSelect={onDownload}>{isHtml ? "HTML" : "Markdown"}</DropdownMenuItem>
                <DropdownMenuItem onSelect={onDownloadPdf}>PDF</DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            {canManage ? (
              <DropdownMenuItem
                onSelect={() =>
                  setMoveTarget([
                    {
                      kind: "artifact",
                      id: artifact._id,
                      name: artifact.name,
                      folderId: artifact.folderId ?? null,
                      isPrivate: artifact.visibility === "private",
                      isPinned: pin?.isPinned,
                      ...onlyInto(artifact),
                    },
                  ])
                }
              >
                <FolderInput />
                Move to…
              </DropdownMenuItem>
            ) : null}
            {fullPageHref ? (
              <DropdownMenuItem onSelect={() => void copyArtifactLink(fullPageHref)}>
                <Link2 />
                Copy link
              </DropdownMenuItem>
            ) : null}
            {canManage ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={() => setIsDeleting(true)}>
                  <Trash2 />
                  Delete…
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
        {moveTarget ? (
          <MoveToFolderDialog
            projectId={artifact.projectId}
            items={moveTarget}
            onClose={() => setMoveTarget((current) => (current === moveTarget ? null : current))}
          />
        ) : null}
        {canManage ? (
          <DeleteArtifactDialog
            artifact={isDeleting ? artifact : null}
            onOpenChange={setIsDeleting}
            // A deleted artifact's page leaves for the Artifacts page; a panel closes.
            onDelete={() => (taskBreadcrumb ? navigation.replace(taskBreadcrumb) : onClose())}
          />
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

type ArtifactVisibility = NonNullable<Doc<"artifacts">["visibility"]>;

const VISIBILITY = {
  private: { label: "Private", icon: Lock, description: "Only you and your agents" },
  team: { label: "Team", icon: Users, description: "Everyone in the workspace" },
} as const satisfies Record<ArtifactVisibility, unknown>;

/** A project artifact's Private/Team switch, for its owner only (docs/specs/project-artifacts.md#visibility). */
function ArtifactVisibilityMenu({
  artifactId,
  visibility,
  ownerId,
  isPinned,
  isInPrivateFolder,
}: {
  artifactId: Id<"artifacts">;
  visibility: ArtifactVisibility;
  ownerId: Id<"users">;
  isPinned: boolean;
  /** Its files stay private (docs/specs/project-artifacts.md#private-folders). */
  isInPrivateFolder: boolean;
}) {
  const viewer = useQuery(api.users.core.current);
  const updateArtifact = useMutation(api.artifacts.artifacts.updateTaskArtifact);
  if (viewer?._id !== ownerId) return null;
  const { label, icon: Icon } = VISIBILITY[visibility];
  const choose = (next: ArtifactVisibility) => {
    if (next === visibility) return;
    // It changes who sees the artifact, so it says so (docs/specs/project-artifacts.md#visibility).
    const done =
      next === "team"
        ? "Now Team: everyone in the workspace can see it"
        : `Now Private${isPinned ? " and unpinned" : ""}: only you and your agents can see it`;
    updateArtifact({ artifactId, visibility: next })
      .then(() => toast.success(done))
      .catch((error) => showConvexErrorToast(error, "Could not change who can see this artifact"));
  };
  return (
    <DropdownMenu>
      <TooltipExt content="Who can see this">
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="h-7 cursor-pointer gap-1 px-2 text-xs" aria-label={`Visibility: ${label}`}>
            <Icon className="size-3.5" />
            {label}
            <ChevronDown className="size-3" />
          </Button>
        </DropdownMenuTrigger>
      </TooltipExt>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuRadioGroup value={visibility} onValueChange={(next) => choose(next as ArtifactVisibility)}>
          {(Object.keys(VISIBILITY) as ArtifactVisibility[]).map((key) => {
            const option = VISIBILITY[key];
            const isBlocked = key === "team" && isInPrivateFolder;
            return (
              <DropdownMenuRadioItem key={key} value={key} disabled={isBlocked} className="items-start data-[disabled]:opacity-100">
                {/* Only these dim: the reason below has to stay readable. */}
                <option.icon className={cn("mt-0.5", isBlocked && "opacity-50")} />
                <span className="flex flex-col">
                  <span className={cn(isBlocked && "opacity-50")}>{option.label}</span>
                  <span className="text-xs text-muted-foreground">{isBlocked ? "Artifacts in private folders can't be shared." : option.description}</span>
                </span>
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Pins a project's Team artifact to the sidebar for the team (docs/specs/project-artifacts.md#pins). */
function ArtifactPinButton({ pin }: { pin: ArtifactPin }) {
  return (
    <TooltipExt content={pin.label}>
      <Button
        variant="ghost"
        size="icon-sm"
        className={cn("cursor-pointer", pin.isPinned && "text-foreground")}
        onClick={pin.toggle}
        aria-label={pin.label}
      >
        <Pin className={cn(pin.isPinned && "fill-current")} />
      </Button>
    </TooltipExt>
  );
}
