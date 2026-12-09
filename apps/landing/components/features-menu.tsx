"use client";

import Link from "next/link";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import type { FeaturePage } from "@/lib/features";

// Hover menu under the header's Features link. Spec: docs/specs/landing-feature-pages.md.
// Icons are inline <use>, not <img>: an image SVG can stay blurry in the fading panel.
const CLOSE_DELAY_MS = 150;

export function FeaturesMenu({ pages, className }: { pages: FeaturePage[]; className: string }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // The cursor's last position on the trigger: the tip of the safe triangle.
  const apex = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const root = panel.current;
    if (!open || !root) return;
    const snap = () => snapIcons(root);
    snap();
    window.addEventListener("resize", snap);
    return () => window.removeEventListener("resize", snap);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const keep = () => { clearTimeout(timer); timer = undefined; };
    const onMove = (event: PointerEvent) => {
      const target = event.target as Node;
      if (trigger.current?.contains(target)) {
        apex.current = { x: event.clientX, y: event.clientY };
        return keep();
      }
      if (panel.current?.contains(target)) return keep();
      // Heading for the panel: inside the triangle from the apex to the panel's top corners.
      const box = panel.current?.getBoundingClientRect();
      const tip = apex.current;
      if (box && tip && box.top > tip.y) {
        const t = (event.clientY - tip.y) / (box.top - tip.y);
        const x = event.clientX;
        if (t >= 0 && t <= 1 && x >= tip.x + t * (box.left - tip.x) && x <= tip.x + t * (box.right - tip.x)) return keep();
      }
      // Keyboard users keep the menu while focus is in it.
      if (root.current?.querySelector(":focus-visible")) return keep();
      timer ??= setTimeout(() => setOpen(false), CLOSE_DELAY_MS);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div
      ref={root}
      onFocus={() => setOpen(true)}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
    >
      {/* A button, not a link: clicking Features only opens the menu. */}
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        className={`flex h-[61px] items-center ${className} ${open ? "text-[#f2f3f5]" : ""}`}
        onPointerEnter={(event) => {
          if (event.pointerType !== "mouse") return;
          apex.current = { x: event.clientX, y: event.clientY };
          setOpen(true);
        }}
        onClick={() => setOpen(true)}
      >
        Features
      </button>
      <div
        ref={panel}
        data-features-menu={open ? "open" : "closed"}
        onClick={() => setOpen(false)}
        className={`absolute inset-x-0 top-[calc(100%+1px)] border-x border-b border-white/[0.07] bg-[#08080d] shadow-[0_24px_48px_-12px_rgba(0,0,0,0.6)] transition-[opacity,visibility] duration-150 motion-reduce:transition-none ${open ? "visible opacity-100" : "invisible opacity-0"}`}
      >
        <ul className="grid grid-cols-3">
          {pages.map((page, index) => (
            <li key={page.slug} className={`border-white/[0.07] ${index < pages.length - 3 ? "border-b" : ""} ${index % 3 < 2 ? "border-r" : ""}`}>
              <Link href={`/features/${page.slug}`} style={{ "--accent": page.color } as CSSProperties} className="group flex h-full items-start gap-6 px-6 py-5 transition-colors hover:bg-white/[0.04] focus-visible:bg-white/[0.04] focus-visible:outline-none">
                <svg width={26} height={26} viewBox="0 0 24 24" aria-hidden="true" className="mt-0.5 shrink-0 text-[#8f94a1] transition-colors duration-200 group-hover:text-(--accent) group-focus-visible:text-(--accent) motion-reduce:transition-none"><use href={`/images/features/${page.slug}.svg#icon`} /></svg>
                <span className="min-w-0">
                  <span className="block text-[14px] font-[520] leading-5 text-[#f2f3f5]">{page.title}</span>
                  <span className="mt-1 block text-[13px] leading-[1.45] text-[#8f94a1]">{page.tagline}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// The grid's cells start at fractional pixels, which blurs an icon; move each onto a whole device pixel.
function snapIcons(root: HTMLElement) {
  const icons = [...root.querySelectorAll<SVGSVGElement>("li svg")];
  for (const icon of icons) icon.style.transform = "";
  const dpr = window.devicePixelRatio;
  const boxes = icons.map((icon) => icon.getBoundingClientRect());
  icons.forEach((icon, index) => {
    const { x, y } = boxes[index];
    icon.style.transform = `translate(${Math.round(x * dpr) / dpr - x}px, ${Math.round(y * dpr) / dpr - y}px)`;
  });
}
