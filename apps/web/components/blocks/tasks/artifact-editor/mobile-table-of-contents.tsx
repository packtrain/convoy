"use client";

import { useState, type RefObject } from "react";

import { ListTree } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";

import { TableOfContents } from "./table-of-contents";
import type { TocHeading } from "./toc-headings";
import { useTableOfContents } from "./use-table-of-contents";

const TOP_OFFSET = 96;

/** A toolbar button opening the headings in a bottom drawer. Heading ids and URL hashes work while it is closed. */
export function MobileTableOfContents({
  headings,
  editorRootRef,
  scrollContainerRef,
  title = "Table of contents",
}: {
  headings: TocHeading[];
  editorRootRef: RefObject<HTMLElement | null>;
  scrollContainerRef?: RefObject<HTMLElement | null>;
  title?: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const { scrollToHeading, visibleActiveHeadingId } = useTableOfContents({
    headings,
    editorRootRef,
    scrollContainerRef,
    topOffset: TOP_OFFSET,
    updateHash: true,
  });

  if (headings.length === 0) {
    return null;
  }

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Open table of contents"
        title="Open table of contents"
        className="size-7 cursor-pointer rounded-[8px] text-muted-foreground hover:bg-muted hover:text-foreground md:hidden"
        onClick={() => setIsOpen(true)}
      >
        <ListTree className="size-4" />
      </Button>

      <Drawer open={isOpen} onOpenChange={setIsOpen} direction="bottom" nested={true}>
        <DrawerContent data-testid="artifact-toc-drawer" className="max-h-[70dvh] overflow-hidden">
          <DrawerHeader className="sr-only">
            <DrawerTitle>{title}</DrawerTitle>
            <DrawerDescription>Navigate to a heading in this document.</DrawerDescription>
          </DrawerHeader>
          {/* Clears the floating mobile nav, so the last heading can scroll into view. */}
          <div className="min-h-0 overflow-y-auto px-3 pt-3 pb-(--mobile-nav-clearance)">
            <TableOfContents
              headings={headings}
              title={title}
              activeHeadingId={visibleActiveHeadingId}
              className="rounded-xl shadow-none"
              onSelect={(index) => {
                scrollToHeading(index);
                setIsOpen(false);
              }}
            />
          </div>
        </DrawerContent>
      </Drawer>
    </>
  );
}
