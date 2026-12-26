"use client";

import { ArrowLeft } from "lucide-react";
import { ContextWindowMeter } from "@/components/blocks/thread/context-window-meter";
import { toContextWindowUsage, type ContextWindowSnapshot } from "@/lib/cli-stream-ui";
import { AppLink, routeTarget } from "@/lib/navigation";

const MAX = 1_048_576;

const STEPS: Array<{ title: string; note: string; snapshot: ContextWindowSnapshot }> = [
  { title: "Before /compact", note: "agy's last reported size.", snapshot: { usedTokens: 316_000, maxTokens: MAX } },
  {
    title: "After /compact",
    note: "agy reports no new size yet, so the ring is empty and dashed.",
    snapshot: { usedTokens: 0, maxTokens: MAX, compacted: true },
  },
  { title: "After the next reply", note: "agy's reply carries the compacted size.", snapshot: { usedTokens: 118_000, maxTokens: MAX } },
];

export default function AntigravityCompactionMeterPlayground() {
  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-3xl space-y-6 px-4 py-8 sm:px-8 sm:py-12">
        <header className="space-y-4">
          <AppLink href={routeTarget("/playground")} className="inline-flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground">
            <ArrowLeft aria-hidden="true" className="size-3.5" /> Playground
          </AppLink>
          <h1 className="text-2xl font-semibold">Antigravity context meter after compaction</h1>
          <p className="text-sm leading-6 text-muted-foreground">
            The real meter through a <code>/compact</code>. agy reports the new size only with the next reply (still true on agy 1.6.1).
            Click a ring for its popover.
          </p>
        </header>
        {STEPS.map((step) => (
          <section key={step.title} className="flex items-center justify-between gap-4 rounded-lg border p-4">
            <div>
              <h2 className="text-sm font-medium">{step.title}</h2>
              <p className="text-xs leading-5 text-muted-foreground">{step.note}</p>
            </div>
            <ContextWindowMeter usage={toContextWindowUsage(step.snapshot)} onCompact={() => {}} />
          </section>
        ))}
      </div>
    </main>
  );
}
