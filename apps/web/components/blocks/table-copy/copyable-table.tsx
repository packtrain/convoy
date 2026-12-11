"use client";

import { CardBlock } from "@/components/custom/card-block";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { getErrorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { CopyIcon, FileCodeIcon, ImageIcon, TextIcon } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { toast } from "sonner";
import { extractTableDataFromElement, type TableData } from "streamdown";
import { TableTooLargeError, tableToAlignedText, tableToHtml, tableToPng } from "./table-formats";

const blob = (text: string, type: string) => new Blob([text], { type });

// Each builder runs inside the click, so Safari keeps the user gesture for clipboard.write.
const FORMATS = [
  {
    label: "Copy as aligned text",
    icon: TextIcon,
    item: (data: TableData) => ({ "text/plain": blob(tableToAlignedText(data), "text/plain") }),
  },
  {
    label: "Copy as HTML",
    icon: FileCodeIcon,
    item: (data: TableData) => ({
      "text/html": blob(tableToHtml(data), "text/html"),
      "text/plain": blob(tableToAlignedText(data), "text/plain"),
    }),
  },
  { label: "Copy as image", icon: ImageIcon, item: (data: TableData) => ({ "image/png": tableToPng(data) }) },
] as const;

/** A Markdown table with a copy menu (docs/specs/cli-thread-table-copy.md). */
export function CopyableTable({ children, className }: { children?: ReactNode; className?: string }) {
  const tableRef = useRef<HTMLTableElement>(null);

  const copy = async (format: (typeof FORMATS)[number]) => {
    const table = tableRef.current;
    if (!table) return;
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
      toast.error("Clipboard is not available");
      return;
    }
    try {
      await navigator.clipboard.write([new ClipboardItem(format.item(extractTableDataFromElement(table)))]);
      toast.success("Table copied");
    } catch (error) {
      const fallback = "Failed to copy table";
      toast.error(error instanceof TableTooLargeError ? getErrorMessage(error, fallback) : fallback);
    }
  };

  return (
    <CardBlock className="relative my-3 overflow-hidden">
      <div className="overflow-x-auto">
        <table ref={tableRef} className={cn("w-full border-collapse [&_thead_th:last-child]:pr-10", className)}>
          {children}
        </table>
      </div>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="icon-xs"
            aria-label="Copy table"
            className="absolute top-1.5 right-1.5 opacity-0 transition-opacity group-focus-within/card-block:opacity-100 group-hover/card-block:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100"
          >
            <CopyIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-max">
          {FORMATS.map((format) => (
            <DropdownMenuItem key={format.label} onSelect={() => void copy(format)}>
              <format.icon />
              {format.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </CardBlock>
  );
}
