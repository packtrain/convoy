"use client"

import { forwardRef, useCallback, useEffect, useRef, useState } from "react"
import { Separator } from "@/components/tiptap-ui-primitive/separator"
import "@/components/tiptap-ui-primitive/toolbar/toolbar.scss"
import { cn } from "@/lib/editor/tiptap-utils"
import { useMenuNavigation } from "@/hooks/ui/use-menu-navigation"
import { useComposedRef } from "@/hooks/react/use-composed-ref"

type BaseProps = React.HTMLAttributes<HTMLDivElement>

interface ToolbarProps extends BaseProps {
  variant?: "floating" | "fixed"
}

const useToolbarNavigation = (
  toolbarRef: React.RefObject<HTMLDivElement | null>
) => {
  const [items, setItems] = useState<HTMLElement[]>([])

  const collectItems = useCallback(() => {
    if (!toolbarRef.current) return []
    return Array.from(
      toolbarRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [role="button"]:not([disabled]), [tabindex="0"]:not([disabled]), [data-toolbar-item]'
      )
    )
  }, [toolbarRef])

  useEffect(() => {
    const toolbar = toolbarRef.current
    if (!toolbar) return

    // The same buttons keep the same array, so the effects below don't re-run.
    const updateItems = () => {
      const next = collectItems()
      setItems((prev) => (prev.length === next.length && prev.every((el, i) => el === next[i]) ? prev : next))
    }

    updateItems()
    const observer = new MutationObserver(updateItems)
    // `disabled` too: Undo/Redo and permissions toggle it on buttons that stay mounted.
    observer.observe(toolbar, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] })

    return () => observer.disconnect()
  }, [collectItems, toolbarRef])

  const { selectedIndex, setSelectedIndex } = useMenuNavigation<HTMLElement>({
    containerRef: toolbarRef,
    items,
    orientation: "horizontal",
    onSelect: (el) => el.click(),
    autoSelectFirstItem: false,
    tabNavigation: false,
  })

  // One Tab stop (WAI-ARIA toolbar): the last focused button, else the first; arrows move between them.
  const [tabStop, setTabStop] = useState<HTMLElement | null>(null)
  useEffect(() => {
    const current = tabStop && items.includes(tabStop) ? tabStop : items[0]
    // Disabled buttons too, so one re-enabled later can't become a second stop. `data-toolbar-item` marks a
    // focusable non-button (the presence facepile), found again at tabIndex -1.
    toolbarRef.current
      ?.querySelectorAll<HTMLElement>('button, [role="button"], [data-toolbar-item]')
      .forEach((item) => (item.tabIndex = item === current ? 0 : -1))
  }, [items, tabStop, toolbarRef])

  useEffect(() => {
    const toolbar = toolbarRef.current
    if (!toolbar) return
    const onFocusIn = (e: FocusEvent) => {
      const index = items.indexOf(e.target as HTMLElement)
      if (index === -1) return
      setSelectedIndex(index)
      setTabStop(items[index])
    }
    // Focus left the toolbar: stop refocusing a button when the toolbar re-renders.
    const onFocusOut = (e: FocusEvent) => {
      if (!toolbar.contains(e.relatedTarget as Node | null)) setSelectedIndex(-1)
    }
    toolbar.addEventListener("focusin", onFocusIn)
    toolbar.addEventListener("focusout", onFocusOut)
    return () => {
      toolbar.removeEventListener("focusin", onFocusIn)
      toolbar.removeEventListener("focusout", onFocusOut)
    }
  }, [items, setSelectedIndex, toolbarRef])

  useEffect(() => {
    const toolbar = toolbarRef.current
    if (!toolbar) return

    const handleFocus = (e: FocusEvent) => {
      const target = e.target as HTMLElement
      if (toolbar.contains(target))
        target.setAttribute("data-focus-visible", "true")
    }

    const handleBlur = (e: FocusEvent) => {
      const target = e.target as HTMLElement
      if (toolbar.contains(target)) target.removeAttribute("data-focus-visible")
    }

    toolbar.addEventListener("focus", handleFocus, true)
    toolbar.addEventListener("blur", handleBlur, true)

    return () => {
      toolbar.removeEventListener("focus", handleFocus, true)
      toolbar.removeEventListener("blur", handleBlur, true)
    }
  }, [toolbarRef])

  useEffect(() => {
    if (selectedIndex !== undefined && items[selectedIndex]) {
      items[selectedIndex].focus()
    }
  }, [selectedIndex, items])
}

export const Toolbar = forwardRef<HTMLDivElement, ToolbarProps>(
  ({ children, className, variant = "fixed", ...props }, ref) => {
    const toolbarRef = useRef<HTMLDivElement>(null)
    const composedRef = useComposedRef(toolbarRef, ref)
    useToolbarNavigation(toolbarRef)

    return (
      <div
        ref={composedRef}
        role="toolbar"
        aria-label="toolbar"
        data-variant={variant}
        className={cn("tiptap-toolbar", className)}
        {...props}
      >
        {children}
      </div>
    )
  }
)
Toolbar.displayName = "Toolbar"

export const ToolbarGroup = forwardRef<HTMLDivElement, BaseProps>(
  ({ children, className, ...props }, ref) => (
    <div
      ref={ref}
      role="group"
      className={cn("tiptap-toolbar-group", className)}
      {...props}
    >
      {children}
    </div>
  )
)
ToolbarGroup.displayName = "ToolbarGroup"

export const ToolbarSeparator = forwardRef<HTMLDivElement, BaseProps>(
  ({ ...props }, ref) => (
    <Separator ref={ref} orientation="vertical" decorative {...props} />
  )
)
ToolbarSeparator.displayName = "ToolbarSeparator"
