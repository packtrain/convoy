"use client";

import type { CSSProperties } from "react";
import { Avatar, AvatarFallback, AvatarGroup, AvatarGroupCount, AvatarImage } from "@/components/ui/avatar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { getInitials } from "@/lib/utils";
import type { PresentPerson } from "./remote-carets";

const MAX_SHOWN = 3;

/** The other people in the doc, each ringed in their caret color. Nothing when you're alone. */
export function PresenceFacepile({ people }: { people: PresentPerson[] }) {
  if (people.length === 0) return null;
  const hidden = people.slice(MAX_SHOWN);
  return (
    <AvatarGroup role="group" aria-label={`In this doc: ${people.map((person) => person.name).join(", ")}`} className="mx-1 -space-x-1.5">
      {people.slice(0, MAX_SHOWN).map((person) => (
        <Tooltip key={person.userId}>
          <TooltipTrigger asChild>
            <Avatar size="sm" data-toolbar-item tabIndex={0} aria-label={person.name} className="ring-2 focus-visible:outline-2 focus-visible:outline-ring" style={{ "--tw-ring-color": person.color } as CSSProperties}>
              <AvatarImage src={person.image} alt="" />
              <AvatarFallback>{getInitials(person.name)}</AvatarFallback>
            </Avatar>
          </TooltipTrigger>
          <TooltipContent>{person.name}</TooltipContent>
        </Tooltip>
      ))}
      {hidden.length > 0 && (
        <Tooltip>
          <TooltipTrigger asChild>
            <AvatarGroupCount data-toolbar-item tabIndex={0} aria-label={hidden.map((person) => person.name).join(", ")} className="text-xs focus-visible:outline-2 focus-visible:outline-ring">+{hidden.length}</AvatarGroupCount>
          </TooltipTrigger>
          <TooltipContent>{hidden.map((person) => person.name).join(", ")}</TooltipContent>
        </Tooltip>
      )}
    </AvatarGroup>
  );
}
