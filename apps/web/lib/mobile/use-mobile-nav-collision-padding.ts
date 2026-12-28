import { useSyncExternalStore } from "react";
import { MOBILE_NAV_BAR_SLOT } from "./constants";

type CollisionPadding = number | Partial<Record<"top" | "right" | "bottom" | "left", number>>;

const GAP = 8;

function subscribe(onChange: () => void) {
  const targets = [window, window.visualViewport];
  for (const target of targets) target?.addEventListener("resize", onChange);
  return () => targets.forEach((target) => target?.removeEventListener("resize", onChange));
}

/** How far from the bottom of the visible screen a popup must stay; 0 when the bar isn't on it, or the keyboard covers it. */
function barClearance() {
  const [rect] = document.querySelector(`[data-slot="${MOBILE_NAV_BAR_SLOT}"]`)?.getClientRects() ?? [];
  const { offsetTop, height } = window.visualViewport ?? { offsetTop: 0, height: window.innerHeight };
  return rect && rect.top < offsetTop + height ? offsetTop + height - rect.top + GAP : 0;
}

/**
 * Collision padding that keeps a popup clear of the phone's bottom bar. Call it in a component that mounts or renders
 * as the popup opens. Spec: docs/specs/mobile-bottom-nav.md#menus-and-the-bar
 */
export function useMobileNavCollisionPadding(padding?: CollisionPadding): CollisionPadding | undefined {
  const clearance = useSyncExternalStore(subscribe, barClearance, () => 0);
  if (clearance === 0) return padding;
  const sides = typeof padding === "number" ? { top: padding, right: padding, bottom: padding, left: padding } : padding;
  return { ...sides, bottom: Math.max(sides?.bottom ?? 0, clearance) };
}
