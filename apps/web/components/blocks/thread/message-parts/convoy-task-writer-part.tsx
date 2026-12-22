"use client";

import type { ReactNode } from "react";
import { SquarePen } from "lucide-react";
import { PriorityIcon } from "@/components/blocks/tasks/task-table/badges";
import { TaskLabelChip } from "@/components/blocks/tasks/task-label-picker";
import { TaskExternalLinkLabel } from "@/components/blocks/tasks/task-detail-sidebar/task-detail-links";
import { PRIORITY_CONFIG } from "@/lib/tasks/constants";
import type { Priority } from "@/lib/tasks/types";
import type { ConvoyTaskWriterPayload } from "@/lib/ai-tools/convoy-task-writer-tool";
import { AppLink } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import {
  CollapsibleToolPart,
  ToolDebugButton,
} from "./components/collapsible-tool-part";
import { ToolStateIcon } from "./components/tool-state-icon";
import { ToolSurface } from "./components/tool-surface";
import {
  TaskRefLink,
  openTaskInPlace,
  useTaskRefHref,
} from "./convoy-task-reader-part";

interface ConvoyTaskWriterPartProps {
  payload: ConvoyTaskWriterPayload;
  onDebug?: () => void;
  /** Opens the written task in the host's sidebar (OS-1686). */
  onOpenTask?: (refId: string) => void;
}

function buildTitle(payload: ConvoyTaskWriterPayload): string {
  return [payload.action, payload.refId, payload.detail]
    .filter(Boolean)
    .join(" ");
}

function isKnownPriority(value: string): value is Priority {
  return value in PRIORITY_CONFIG;
}

function PriorityChange({ priority }: { priority: string }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-foreground">
      <span className="text-muted-foreground">Priority →</span>
      {isKnownPriority(priority) ? <PriorityIcon priority={priority} /> : null}
      {priority}
    </span>
  );
}

function LabelChange({ label }: { label: string | null }) {
  if (label === null) {
    return <span className="text-xs text-muted-foreground">Label cleared</span>;
  }
  return (
    <span className="inline-flex min-w-0 shrink-0 items-center gap-1.5 text-xs">
      <span className="text-muted-foreground">Label →</span>
      {/* Real label chip; the project color is not fetched here, so no dot. */}
      <TaskLabelChip label={{ name: label }} />
    </span>
  );
}

/**
 * What the row cannot say in its summary, rendered inline after it (OS-1769):
 * an `update_task`'s changed fields and the written link. Status is skipped —
 * the row's `→ <status>` detail already carries it.
 */
function renderInlineChanges(payload: ConvoyTaskWriterPayload): ReactNode {
  if (payload.link) {
    return <TaskExternalLinkLabel link={payload.link} className="flex-1" />;
  }

  if (
    payload.kind !== "update_task" ||
    !(
      payload.priority ||
      payload.label !== undefined ||
      (payload.changes?.length ?? 0) > 0
    )
  ) {
    return null;
  }

  // One line, never wrapping: a second line holding only the row's right half
  // reads as broken. The compact chips stay whole; the plain-text changes join
  // into a single span that truncates.
  return (
    <div className="flex min-w-0 flex-1 items-center gap-3 whitespace-nowrap">
      {payload.priority ? <PriorityChange priority={payload.priority} /> : null}
      {payload.label !== undefined ? (
        <LabelChange label={payload.label} />
      ) : null}
      {payload.changes?.length ? (
        <span className="truncate text-xs text-muted-foreground">
          {payload.changes.join(" · ")}
        </span>
      ) : null}
    </div>
  );
}

/**
 * A write is a destination, not a disclosure: the summary row opens the task in
 * the sidebar rather than expanding an accordion (OS-1686). The exception is a
 * completed multi-task move, whose row expands to the moved refs.
 */
export function ConvoyTaskWriterPart({
  payload,
  onDebug,
  onOpenTask,
}: ConvoyTaskWriterPartProps) {
  const title = buildTitle(payload);
  const refId = payload.refId;
  const taskHref = useTaskRefHref(refId ?? "");
  // The changes sit inline after the summary and take the row's spare width, so
  // the (short) summary stops flexing (OS-1769).
  const inlineChanges = renderInlineChanges(payload);
  const rowClassName = cn(
    "flex min-w-0 items-center gap-2 text-left text-sm text-muted-foreground",
    inlineChanges ? "shrink-0" : "flex-1"
  );
  const serverBadge = (
    <span className="shrink-0 rounded border border-border bg-muted px-1.5 text-xs text-muted-foreground">
      {payload.server}
    </span>
  );
  // The row's leading icon carries pending and failed states, so neither needs
  // a body of its own (OS-1769).
  const rowContent = (
    <>
      <ToolStateIcon
        state={payload.state}
        errorText={payload.errorText}
        icon={SquarePen}
      />
      <span className="truncate whitespace-nowrap">{title}</span>
      {serverBadge}
    </>
  );

  const { taskRefs } = payload;
  if (payload.state === "output-available" && taskRefs?.length) {
    return (
      <CollapsibleToolPart
        icon={SquarePen}
        state={payload.state}
        title={title}
        trailing={serverBadge}
        onDebug={onDebug}
        renderChildren={() => (
          <ToolSurface className="flex flex-col gap-1.5">
            {taskRefs.map((ref) => (
              <TaskRefLink key={ref} refId={ref} onOpenTask={onOpenTask} />
            ))}
          </ToolSurface>
        )}
      />
    );
  }

  return (
    <div className="group/tool flex w-full min-w-0 items-center gap-2">
      {refId && taskHref ? (
        <AppLink
          href={taskHref}
          onClick={(event) => openTaskInPlace(event, refId, onOpenTask)}
          className={cn(rowClassName, "cursor-pointer hover:text-foreground")}
        >
          {rowContent}
        </AppLink>
      ) : (
        <div className={rowClassName}>{rowContent}</div>
      )}
      {inlineChanges}
      {onDebug && <ToolDebugButton onDebug={onDebug} />}
    </div>
  );
}
