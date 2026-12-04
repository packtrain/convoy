"use client";

import Link from "next/link";
import { useState } from "react";
import type { FeaturePage } from "@/lib/features";

// Header menu below 768px. Spec: docs/specs/landing-hero.md.
export function MobileMenu({ links, pages }: { links: { href: string; label: string }[]; pages: FeaturePage[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="md:hidden" onKeyDown={(event) => { if (event.key === "Escape") setOpen(false); }}>
      <button
        type="button"
        aria-label={open ? "Close menu" : "Open menu"}
        aria-expanded={open}
        aria-controls="mobile-menu"
        onClick={() => setOpen(!open)}
        className="grid size-9 cursor-pointer place-items-center rounded-full text-[#f2f3f5] transition-colors hover:bg-white/[0.08]"
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="size-5" aria-hidden>
          <path d={open ? "M3.5 3.5l9 9M12.5 3.5l-9 9" : "M2 5.5h12M2 10.5h12"} />
        </svg>
      </button>
      {open && (
        <div
          id="mobile-menu"
          onClick={() => setOpen(false)}
          className="absolute inset-x-0 top-[calc(100%+1px)] h-[calc(100dvh-62px)] overflow-y-auto overscroll-contain bg-[#08080d] px-6 pb-10"
        >
          <ul>
            {links.map((link) => (
              <li key={link.label} className="border-b border-white/[0.07]">
                <Link href={link.href} className="block py-4 text-[17px] leading-6 font-[510] text-[#f2f3f5]">{link.label}</Link>
                {link.label === "Features" && pages.length > 0 && (
                  <ul className="grid grid-cols-2 gap-x-4 pb-3">
                    {pages.map((page) => (
                      <li key={page.slug}>
                        <Link href={`/features/${page.slug}`} className="block py-2 text-[14px] leading-5 text-[#8f94a1]">{page.title}</Link>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
