"use client"

import { useTheme } from "next-themes"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon } from "lucide-react"
import { Spinner } from "@/components/custom/spinner"

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme()

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      closeButton
      // Sonner's default for a corner is toward that edge only; a swipe to either side should dismiss.
      swipeDirections={["left", "right", "bottom"]}
      icons={{
        success: (
          <CircleCheckIcon className="size-4" />
        ),
        info: (
          <InfoIcon className="size-4" />
        ),
        warning: (
          <TriangleAlertIcon className="size-4" />
        ),
        error: (
          <OctagonXIcon className="size-4" />
        ),
        loading: (
          <Spinner />
        ),
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: "cn-toast !items-start !gap-2",
          icon: "!mt-[3px]",
          // min-w-0: without it a nowrap child (e.g. a truncated title in a
          // description) blows this flex item past the toast width.
          content: "!gap-0.5 min-w-0",
          // A description can have a line per reason.
          description: "!leading-5 whitespace-pre-line",
          // Sonner paints `[data-button]` with `--normal-text` as background,
          // which turns bright white in dark mode; match the dark outline button.
          actionButton:
            "dark:!border dark:!border-input dark:!bg-input/30 dark:!text-foreground dark:hover:!bg-input/50 dark:focus-visible:!border-ring dark:focus-visible:!ring-[3px] dark:focus-visible:!ring-ring/50",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
