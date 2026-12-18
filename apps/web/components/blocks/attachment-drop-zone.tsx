"use client";

import { useState, useCallback, type ReactNode, type DragEvent } from "react";
import { cn } from "@/lib/utils";

interface AttachmentDropZoneProps {
  children: ReactNode;
  onDrop: (files: File[]) => void;
  disabled?: boolean;
  className?: string;
}

export function AttachmentDropZone({
  children,
  onDrop,
  disabled = false,
  className,
}: AttachmentDropZoneProps) {
  // How deep a file drag is inside the zone; the overlay shows while it's above zero.
  const [depth, setDepth] = useState(0);
  // Read-only mid-drag: drop the count, so nothing sticks once editing returns.
  if (disabled && depth !== 0) setDepth(0);
  const isDragging = !disabled && depth > 0;

  const handleDragEnter = useCallback(
    (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      // Only file drags count: an inner target can take any other drag's drop, which never reaches the reset below.
      if (disabled || !e.dataTransfer.types.includes("Files")) return;
      setDepth((d) => d + 1);
    },
    [disabled]
  );

  const handleDragLeave = useCallback((e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!e.dataTransfer.types.includes("Files")) return;
    setDepth((d) => Math.max(0, d - 1));
  }, []);

  const handleDragOver = useCallback((e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  }, []);

  const handleDrop = useCallback(
    (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setDepth(0);

      if (disabled) return;

      const files = Array.from(e.dataTransfer.files);
      if (files.length > 0) {
        onDrop(files);
      }
    },
    [disabled, onDrop]
  );

  return (
    <div
      className={cn(
        "relative transition-shadow duration-200",
        isDragging && "shadow-[inset_0_0_20px_rgba(59,130,246,0.5)]",
        className
      )}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {children}
      {isDragging && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-[inherit] bg-blue-500/10">
          <span className="rounded-lg bg-background/80 px-4 py-2 font-medium text-blue-500">
            Drop files to attach
          </span>
        </div>
      )}
    </div>
  );
}
