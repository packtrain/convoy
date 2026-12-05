"use client";

import { useId, useRef, useState, type KeyboardEvent } from "react";
import type { Cell } from "./types";
import { Inline } from "./inline";

// Tabs beside one mock; every panel is in the HTML, the first one shown.
export function TabList({ tabs }: { tabs: Cell[] }) {
  const [active, setActive] = useState(0);
  const id = useId();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (event: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = (active + step + tabs.length) % tabs.length;
    setActive(next);
    buttons.current[next]?.focus();
  };
  return (
    <div className="grid lg:grid-cols-[320px_minmax(0,1fr)]">
      <div role="tablist" aria-orientation="vertical" onKeyDown={onKeyDown} className="flex flex-col border-white/[0.07] max-lg:border-b lg:border-r">
        {tabs.map((tab, i) => (
          <button
            key={tab.title}
            ref={(el) => { buttons.current[i] = el; }}
            type="button"
            role="tab"
            id={`${id}-tab-${i}`}
            aria-selected={i === active}
            aria-controls={`${id}-panel-${i}`}
            tabIndex={i === active ? 0 : -1}
            onClick={() => setActive(i)}
            className="group cursor-pointer border-b border-white/[0.07] px-8 py-5 text-left transition-colors last:border-b-0 hover:bg-white/[0.02] aria-selected:bg-white/[0.04] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white/40 sm:px-10"
          >
            <span className="block font-mono text-[12px] tracking-[0.08em] text-[#8f94a1] uppercase group-aria-selected:text-[#f2f3f5]">{tab.title}</span>
            <span className="mt-1.5 block text-[14px] leading-relaxed text-[#8f94a1]"><Inline text={tab.body} /></span>
          </button>
        ))}
      </div>
      {tabs.map((tab, i) => (
        <div key={tab.title} role="tabpanel" id={`${id}-panel-${i}`} aria-labelledby={`${id}-tab-${i}`} hidden={i !== active} className="min-w-0 p-3 sm:p-6">
          {/* Cropped like the homepage project frame: no bottom border, a 120px fade. */}
          <div className="relative h-[380px] overflow-hidden sm:h-[520px] rounded-t-lg border border-b-0 border-white/[0.12] after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:z-[5] after:h-[120px] after:bg-gradient-to-b after:from-transparent after:to-[#08080d] after:content-['']">
            {/* Drawn at 80% from 640px up, so three Board columns fit the panel. A phone shows one column at full size. */}
            <div className="h-full sm:h-[125%] sm:w-[125%] sm:origin-top-left sm:scale-[0.8]">{tab.mock}</div>
          </div>
        </div>
      ))}
    </div>
  );
}
