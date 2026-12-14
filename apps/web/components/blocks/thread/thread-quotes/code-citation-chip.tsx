"use client";

import { FileCode } from "lucide-react";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import type { CodeCitation } from "./code-citation";

/** A sent message's quoted code lines: file name and range, the lines on hover or focus. */
export function CodeCitationChip({ citation }: { citation: CodeCitation }) {
  return (
    <HoverCard openDelay={250} closeDelay={100}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          data-code-citation=""
          aria-label={`${citation.path} ${citation.lines}`}
          className="inline cursor-default rounded bg-muted px-1 py-0.5 text-left font-medium text-info break-all focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <FileCode aria-hidden="true" className="mr-0.5 inline-block size-3.5 align-[-0.125em]" />
          {citation.path.split("/").pop()} {citation.lines}
        </button>
      </HoverCardTrigger>
      <HoverCardContent side="top" align="start" collisionPadding={12} className="z-[110] w-auto max-w-[min(36rem,calc(100vw-24px))] p-0">
        <div className="truncate border-b px-3 py-1.5 font-mono text-xs text-muted-foreground">
          {citation.path} · {citation.lines}
        </div>
        <pre className="max-h-64 overflow-auto px-3 py-2 font-mono text-xs leading-5">{citation.code}</pre>
      </HoverCardContent>
    </HoverCard>
  );
}
