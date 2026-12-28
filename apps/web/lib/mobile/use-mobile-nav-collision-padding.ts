import { useState } from "react";
import { MOBILE_NAV_BAR_SLOT } from "./constants";

type CollisionPadding = number | Partial<Record<"top" | "right" | "bottom" | "left", number>>;

const GAP = 8;

/** How far from the bottom of the screen a menu must stay; 0 when the bar isn't on screen. */
function barClearance() {
  if (typeof document === "undefined") return 0;
  const [rect] = document.querySelector(`[data-slot="${MOBILE_NAV_BAR_SLOT}"]`)?.getClientRects() ?? [];
  return rect ? window.innerHeight - rect.top + GAP : 0;
}

/**
 * Collision padding that keeps a menu clear of the phone's bottom bar. Call it in a component that mounts as the
 * menu opens. Spec: docs/specs/mobile-bottom-nav.md#menus-and-the-bar
 */
export function useMobileNavCollisionPadding(padding?: CollisionPadding): CollisionPadding | undefined {
  const [clearance] = useState(barClearance);
  if (clearance === 0) return padding;
  const sides = typeof padding === "number" ? { top: padding, right: padding, bottom: padding, left: padding } : padding;
  return { ...sides, bottom: Math.max(sides?.bottom ?? 0, clearance) };
}
