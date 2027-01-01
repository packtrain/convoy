"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { countApplyChangesLines, isWholeFile, type RequestedChange } from "@/lib/ai-tools/apply-changes-tool";
import { ChangeDiff } from "./message-parts/apply-changes-tool-part";

const KIND_LABELS: Record<string, string> = { add: "New", delete: "Deleted" };

function ChangeBody({ change }: { change: RequestedChange }) {
  if (change.diff === "") {
    const text = change.partial ? "The request doesn't include this change." : isWholeFile(change) ? "Empty file." : "Only the name changes.";
    return <p className="px-3 py-1.5 text-xs text-muted-foreground">{text}</p>;
  }
  // The diff view may drop or misread a cut patch, so it shows as it came.
  if (change.partial) return <pre className="p-2 font-mono text-xs break-all whitespace-pre-wrap">{change.diff}</pre>;
  return (
    <div className="*:rounded-none *:border-0">
      <ChangeDiff change={change} showPath={false} />
    </div>
  );
}

/** The files an approval card asks to change, one open at a time. Spec: docs/specs/cli-interactive-approvals.md#edit-previews. */
export function RequestedChanges({ changes }: { changes: RequestedChange[] }) {
  const [openIndex, setOpenIndex] = useState<number | null>(0);
  const openFile = useRef<HTMLDetailsElement>(null);

  // The closed file's scroll position would open the next one midway, its first lines out of sight.
  useLayoutEffect(() => {
    const list = openFile.current?.parentElement;
    if (!openFile.current || !list) return;
    const hidden = list.getBoundingClientRect().top - openFile.current.getBoundingClientRect().top;
    if (hidden > 0) list.scrollTop -= hidden;
  }, [openIndex]);

  return (
    <div className="mb-2 max-h-[min(44dvh,22rem)] divide-y divide-border overflow-auto rounded-md border border-border">
      {changes.map((change, index) => {
        const open = index === openIndex;
        const label = change.partial ? "Partial" : change.movePath ? "Moved" : KIND_LABELS[change.kind ?? ""];
        const { additions, deletions } = countApplyChangesLines([change]);
        return (
          <details key={index} ref={open ? openFile : undefined} open={open}>
            <summary
              className="sticky top-0 z-10 flex cursor-pointer list-none items-center gap-2 bg-muted px-2 py-2 text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden"
              onClick={(event) => {
                event.preventDefault();
                setOpenIndex(open ? null : index);
              }}
            >
              <ChevronRight aria-hidden="true" className={`size-3.5 shrink-0 ${open ? "rotate-90" : ""}`} />
              <span className="mr-auto min-w-0 font-mono break-all">
                {change.movePath ? `${change.path} → ${change.movePath}` : change.path}
              </span>
              {label ? <span className="shrink-0 text-muted-foreground">{label}</span> : null}
              {change.partial || change.diff === "" ? null : (
                <span className="flex shrink-0 gap-1 tabular-nums" aria-label={`${additions} additions, ${deletions} deletions`}>
                  <span className="text-success">+{additions}</span>
                  <span className="text-destructive">-{deletions}</span>
                </span>
              )}
            </summary>
            {open ? <ChangeBody change={change} /> : null}
          </details>
        );
      })}
    </div>
  );
}
