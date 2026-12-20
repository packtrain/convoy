"use client";

import { useState } from "react";
import { ArrowLeft, Check, MessageCircleQuestion } from "lucide-react";
import { MessageResponse } from "@/components/ai-elements/message";
import { QuestionOptionRow } from "@/components/blocks/thread/question-option-list";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AppLink, routeTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { QUESTIONS, type PreviewOption, type PreviewQuestion } from "./fixtures";

type Placement = "below" | "side" | "inline";

const PLACEMENTS: Record<Placement, { title: string; description: string }> = {
  below: {
    title: "A — Below the options",
    description: "The scope in OS-3132. One box under the list, the same in every width. It keeps the height of the tallest preview (capped at 18rem), so Send answers stays put while you hover.",
  },
  side: {
    title: "B — Beside the options",
    description: "Options left, preview right once the card is 560px wide; below that it falls back to A. Closest to Claude Code's terminal picker, but halves the width a mockup gets.",
  },
  inline: {
    title: "C — Inside the focused row",
    description: "The preview opens under its own option, like the Other… field. Clear which option it belongs to, but the list jumps as focus moves, so it never follows hover.",
  },
};

const WIDTHS = [
  { key: "wide", label: "Thread", px: 720 },
  { key: "mini", label: "Mini preview", px: 480 },
  { key: "phone", label: "Phone", px: 360 },
] as const;

export default function OptionPreviewsPlaygroundPage() {
  const [placement, setPlacement] = useState<Placement>("below");
  const [width, setWidth] = useState<(typeof WIDTHS)[number]["key"]>("wide");
  const [followHover, setFollowHover] = useState(true);
  const px = WIDTHS.find(item => item.key === width)?.px ?? 720;

  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-6xl space-y-8 px-4 py-8 sm:px-8">
        <header className="space-y-3">
          <AppLink href={routeTarget("/playground")} className="inline-flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground">
            <ArrowLeft aria-hidden="true" className="size-3.5" /> Playground
          </AppLink>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold">Option previews</h1>
            <span className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground">OS-3132</span>
          </div>
          <p className="max-w-2xl text-sm leading-6 text-muted-foreground">
            Agent questions whose options carry a Markdown <code>preview</code>. Hover, tab or
            arrow through the options to see each one. The second tab mixes in an option with no
            preview; the third is multi-select.
          </p>
        </header>

        <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_260px]">
          <div className="min-w-0">
            <div className="mx-auto w-full min-w-0" style={{ maxWidth: px }}>
              <DemoCard key={placement} placement={placement} followHover={followHover && placement !== "inline"} />
            </div>
            <p className="mt-3 text-center text-xs text-muted-foreground">Local sample data. Nothing is sent.</p>
          </div>

          <aside aria-label="Design controls" className="space-y-6">
            <div className="space-y-3">
              <h2 className="text-sm font-medium">Placement</h2>
              <div className="flex flex-col gap-2" role="group" aria-label="Preview placement">
                {(Object.keys(PLACEMENTS) as Placement[]).map(key => (
                  <button key={key} type="button" aria-pressed={placement === key} onClick={() => setPlacement(key)}
                    className={cn("cursor-pointer rounded-md border px-3 py-2 text-left transition-colors", placement === key ? "border-foreground/25 bg-muted" : "border-border hover:bg-muted/50")}>
                    <span className="block text-xs font-medium">{PLACEMENTS[key].title}</span>
                    <span className="mt-1 block text-xs leading-5 text-muted-foreground">{PLACEMENTS[key].description}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-3 border-t border-border pt-5">
              <h2 className="text-sm font-medium">Card width</h2>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Card width">
                {WIDTHS.map(item => (
                  <Button key={item.key} size="sm" variant={width === item.key ? "secondary" : "outline"}
                    aria-pressed={width === item.key} onClick={() => setWidth(item.key)}>{item.label}</Button>
                ))}
              </div>
              <p className="text-xs leading-5 text-muted-foreground">The mini preview popover is 30rem. Wide mockups scroll inside the box instead of widening it.</p>
            </div>

            <div className="space-y-3 border-t border-border pt-5">
              <h2 className="text-sm font-medium">Mouse</h2>
              <label className={cn("flex items-center gap-2 text-xs", placement === "inline" && "opacity-50")}>
                <input type="checkbox" checked={followHover} disabled={placement === "inline"}
                  onChange={event => setFollowHover(event.target.checked)} className="accent-current" />
                Preview follows hover
              </label>
              <p className="text-xs leading-5 text-muted-foreground">
                Off: the box shows the focused option, else the selected one. Clicking selects, so a
                mouse user sees only what they picked.
              </p>
            </div>
          </aside>
        </div>
      </div>
    </main>
  );
}

function DemoCard({ placement, followHover }: { placement: Placement; followHover: boolean }) {
  const [tab, setTab] = useState("0");
  const [selected, setSelected] = useState<Record<number, string[]>>({});
  const answered = QUESTIONS.filter((_, index) => (selected[index] ?? []).length > 0).length;

  return (
    <div className="min-w-0 rounded-lg border border-border bg-card p-3">
      <div className="mb-2 flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-sm font-medium">
          <MessageCircleQuestion className="size-4 shrink-0" />
          <span className="truncate">Claude has a question</span>
        </div>
        <span className="text-xs whitespace-nowrap text-muted-foreground">{answered} of {QUESTIONS.length} answered</span>
      </div>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList variant="underline" className="flex-nowrap overflow-x-auto">
          {QUESTIONS.map((question, index) => (
            <TabsTrigger key={index} value={String(index)} className="cursor-pointer gap-1.5">
              <Check className={cn("size-3.5", (selected[index] ?? []).length === 0 && "opacity-30")} />
              {question.header}
            </TabsTrigger>
          ))}
        </TabsList>
        {QUESTIONS.map((question, index) => (
          <TabsContent key={index} value={String(index)} className="pt-3">
            <QuestionWithPreviews
              name={`demo-question-${index}`}
              question={question}
              placement={placement}
              followHover={followHover}
              selectedLabels={selected[index] ?? []}
              onToggle={label => setSelected(previous => {
                const current = previous[index] ?? [];
                const next = !question.multiSelect ? [label]
                  : current.includes(label) ? current.filter(item => item !== label) : [...current, label];
                return { ...previous, [index]: next };
              })}
            />
          </TabsContent>
        ))}
      </Tabs>
      <div className="mt-3">
        <Button size="sm" disabled={answered < QUESTIONS.length}><Check className="size-3.5" /> Send answers</Button>
      </div>
    </div>
  );
}

function QuestionWithPreviews({
  name, question, placement, followHover, selectedLabels, onToggle,
}: {
  name: string;
  question: PreviewQuestion;
  placement: Placement;
  followHover: boolean;
  selectedLabels: string[];
  onToggle: (label: string) => void;
}) {
  const [focused, setFocused] = useState<number | null>(null);
  const [hovered, setHovered] = useState<number | null>(null);
  const lastSelected = question.options.findLastIndex(option => selectedLabels.includes(option.label));
  const shown = (followHover ? hovered : null) ?? focused ?? (lastSelected >= 0 ? lastSelected : 0);
  const hasPreviews = question.options.some(option => option.preview);
  const state = shown === hovered && followHover ? "Hovered"
    : selectedLabels.includes(question.options[shown].label) ? "Selected"
      : shown === focused ? "Focused" : "Nothing picked yet";
  const box = hasPreviews ? <PreviewBox options={question.options} shown={shown} state={state} /> : null;

  const list = (
    <div className="flex min-w-0 flex-col gap-0.5" {...(!question.multiSelect && { role: "radiogroup" })}
      onMouseLeave={() => setHovered(null)}>
      {question.options.map((option, index) => (
        <div key={index} onMouseEnter={() => setHovered(index)}
          onFocus={() => setFocused(index)}>
          <QuestionOptionRow
            id={`${name}-option-${index}`}
            name={name}
            label={option.label}
            description={option.description}
            multiSelect={question.multiSelect === true}
            checked={selectedLabels.includes(option.label)}
            onToggle={() => onToggle(option.label)}
          >
            {placement === "inline" && index === shown ? box : null}
          </QuestionOptionRow>
        </div>
      ))}
    </div>
  );

  return (
    <div className="min-w-0">
      <p className="mb-1.5 text-sm">{question.question}</p>
      {placement === "inline" ? list : placement === "side" ? (
        <div className="@container min-w-0">
          <div className="grid min-w-0 gap-2 @min-[560px]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @min-[560px]:items-start">
            {list}
            {box}
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {list}
          {box}
        </div>
      )}
    </div>
  );
}

/**
 * Monospace Markdown box; `whitespace-pre` keeps unfenced ASCII mockups aligned and scrolls instead of wrapping.
 * Every preview sits in one grid cell, so the box keeps the tallest one's height and Send doesn't jump.
 */
function PreviewBox({ options, shown, state }: { options: PreviewOption[]; shown: number; state: string }) {
  return (
    <section aria-label={`Preview of ${options[shown].label}`} className="min-w-0 overflow-hidden rounded-md border border-border bg-background">
      <div className="flex min-w-0 items-center justify-between gap-2 border-b border-border/60 px-2.5 py-1.5 text-xs">
        <span className="truncate font-medium">{options[shown].label}</span>
        <span className="shrink-0 text-muted-foreground">{state}</span>
      </div>
      <div className="grid min-w-0 *:[grid-area:1/1]">
        {options.map((option, index) => (
          <div key={index} aria-hidden={index !== shown} className={cn("min-w-0", index !== shown && "invisible")}>
            {option.preview ? (
              <div tabIndex={index === shown ? 0 : -1} className="max-h-72 overflow-auto px-3 py-2.5 font-mono text-xs leading-5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
                <MessageResponse className="[&_p]:whitespace-pre [&_pre]:my-0">{option.preview}</MessageResponse>
              </div>
            ) : (
              <p className="px-3 py-2.5 text-xs text-muted-foreground">No preview for this option.</p>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
