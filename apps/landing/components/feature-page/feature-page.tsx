import { Geist_Mono, Inter } from "next/font/google";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { GitHubButton } from "@/components/header";
import { featurePages, type FeaturePage } from "@/lib/features";
import { Inline } from "./inline";
import { TabList } from "./tab-list";
import type { Caption, Cell, FeaturePageContent, Section } from "./types";

// Layout pieces of a finished feature page. Spec: docs/specs/landing-feature-pages.md.
const inter = Inter({ subsets: ["latin"], variable: "--font-preview-sans" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-preview-mono" });

const LINE = "border-white/[0.07]";
const DIM = "text-[#8f94a1]";
const LABEL = "text-[12px] font-medium tracking-[0.08em] text-[#a3a3a3] uppercase";
const H2 = "max-w-[20ch] text-[28px] font-[450] leading-[1.08] tracking-[-0.035em] text-balance sm:text-[34px]";
const LINK = "inline-flex items-center gap-2 text-[13px] text-[#c6cad3] transition-colors hover:text-white";

function CaptionText({ caption }: { caption: Caption }) {
  return (
    <>
      <h3 className="text-[15px] font-[520] text-[#f2f3f5]">{caption.title}</h3>
      <p className={`mt-2 max-w-[48ch] text-[15px] leading-relaxed ${DIM}`}><Inline text={caption.body} /></p>
    </>
  );
}

function SectionCopy({ section, className = "" }: { section: Section; className?: string }) {
  return (
    <div className={className}>
      <p className={`mb-5 flex flex-wrap items-center gap-x-3 gap-y-2 whitespace-nowrap ${LABEL}`}>{section.label}{section.soon ? <span data-soon className={`rounded-full border ${LINE} px-2 py-0.5 text-[11px] tracking-[0.06em] text-[#c6cad3]`}>Coming soon</span> : null}</p>
      <h2 className={H2}>{section.title}</h2>
    </div>
  );
}

function SectionBody({ section, className = "" }: { section: Section; className?: string }) {
  return (
    <div className={className}>
      <p className={`max-w-[52ch] text-[15px] leading-relaxed ${DIM}`}><Inline text={section.body} /></p>
      {section.link ? <Link href={section.link.href} className={`mt-6 ${LINK}`}>{section.link.label} <ArrowRight aria-hidden className="size-4" /></Link> : null}
    </div>
  );
}

// Two columns: label and heading left, body right.
function SectionHead({ section }: { section: Section }) {
  return (
    <div className={`grid gap-6 border-b ${LINE} p-8 sm:p-10 lg:grid-cols-2 lg:gap-12`}>
      <SectionCopy section={section} />
      <div className="min-w-0 lg:pt-9">
        <SectionBody section={section} />
      </div>
    </div>
  );
}

// A large mock cropped at the right and bottom, with its caption in the faded corner. A data-fit mock keeps its caption under it.
function Stage({ mock, caption }: { mock: React.ReactNode; caption?: Caption }) {
  const fit = caption ? "has-[[data-fit]]:h-[684px] sm:has-[[data-fit]]:h-[728px]" : "has-[[data-fit]]:h-[548px] sm:has-[[data-fit]]:h-[612px]";
  return (
    <div className={`group relative h-[560px] overflow-hidden bg-[radial-gradient(ellipse_70%_60%_at_50%_0%,rgb(255_255_255/0.07),transparent)] sm:h-[700px] ${fit}`}>
      {/* On a phone the mock is as wide as the stage, so it draws its own narrow layout at full size.
          A 500px mock with data-fit shows whole: the stage ends under it, without the fade.
          A data-end mock keeps its right edge in frame, so a narrow stage crops its left side instead.
          A data-shrink mock narrows with a stage under 1168px, its right edge 32px inside, instead of cropping. */}
      <div aria-hidden inert className="absolute top-6 -right-px left-6 h-[720px] overflow-hidden rounded-[10px] border border-white/10 shadow-[0_24px_64px_-12px_#000c] sm:top-14 sm:right-auto sm:left-14 sm:w-[1080px] has-[[data-fit]]:h-auto sm:has-[[data-end]]:left-[min(3.5rem,calc(100%_-_1104px))] sm:has-[[data-shrink]]:max-w-[calc(100%_-_5.5rem)]">
        {mock}
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[42%] group-has-[[data-fit]]:hidden bg-gradient-to-b from-transparent via-[#08080d]/90 to-[#08080d]" />
      {/* The caption carries its own backing, so it stays readable at any height. */}
      {caption ? (
        <div className="absolute inset-x-0 bottom-0 bg-[linear-gradient(to_bottom,transparent,#08080d_72px)] px-8 pt-24 pb-8 group-has-[[data-fit]]:bg-none group-has-[[data-fit]]:pt-0 sm:px-10 sm:pb-10">
          <CaptionText caption={caption} />
        </div>
      ) : null}
    </div>
  );
}

// Two across; each cell is a small fragment above its caption. A lone cell spans both, its caption beside the fragment.
// Three cells are steps, at 3 : 3 : 5 from lg: the mocks share one bottom line, and a rule joins the step markers.
// `plain` keeps three cells in equal columns on the same bottom line from xl, without markers; narrower, each mock sits beside its caption.
function CaptionGrid({ cells, first = false, plain = false }: { cells: Cell[]; first?: boolean; plain?: boolean }) {
  const steps = cells.length === 3;
  if (steps && plain) return (
    <div className={`grid ${first ? "" : "border-t"} ${LINE} xl:grid-cols-3 xl:grid-rows-[auto_auto]`}>
      {cells.map((cell, i) => (
        <div key={cell.title} className={`flex min-w-0 flex-col ${LINE} md:max-xl:grid md:max-xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] md:max-xl:items-center xl:row-span-2 xl:grid xl:grid-cols-[minmax(0,1fr)] xl:grid-rows-subgrid ${i < 2 ? "max-xl:border-b xl:border-r" : ""}`}>
          <div aria-hidden inert className="flex items-end px-8 pt-12 pb-8 sm:px-10 md:max-xl:py-12 xl:px-12 xl:pt-16 xl:pb-10"><div className="w-full min-w-0">{cell.mock}</div></div>
          <div className="px-8 pb-10 sm:px-10 md:max-xl:py-12 md:max-xl:pl-2 xl:px-12 xl:pb-14"><CaptionText caption={cell} /></div>
        </div>
      ))}
    </div>
  );
  return (
    <div className={`grid ${first ? "" : "border-t"} ${LINE} ${steps ? "lg:grid-cols-[minmax(0,3fr)_minmax(0,3fr)_minmax(0,5fr)] lg:grid-rows-[auto_auto]" : "sm:grid-cols-2"}`}>
      {cells.map((cell, i) => (
        <div key={cell.title} className={`flex min-w-0 flex-col ${LINE} ${steps ? `lg:row-span-2 lg:grid lg:grid-rows-subgrid ${i < 2 ? "max-lg:border-b lg:border-r" : ""}` : `${cells.length === 1 ? "sm:col-span-2 sm:grid sm:grid-cols-2 sm:items-center" : i % 2 === 0 ? "sm:border-r" : ""} ${i < cells.length - 1 ? "max-sm:border-b" : ""} ${i < cells.length - 2 ? "sm:border-b" : ""}`}`}>
          {/* Fragments start on the caption's inset. Wide ones fade out where the cell crops them; on a phone they narrow to fit. */}
          <div aria-hidden inert className={`flex overflow-hidden px-8 sm:px-10 ${steps ? "items-end pt-10 pb-8 lg:px-8" : "h-[340px] items-center sm:[mask-image:linear-gradient(to_right,#000_calc(100%-56px),transparent)]"}`}><div className="w-full min-w-0">{cell.mock}</div></div>
          <div className={`px-8 pb-8 sm:px-10 ${steps ? "lg:px-8" : ""} ${cells.length === 1 ? "sm:py-10" : "sm:pb-10"}`}>
            {steps ? <StepMarker step={i + 1} /> : null}
            <CaptionText caption={cell} />
          </div>
        </div>
      ))}
    </div>
  );
}

// The step number; from lg a rule joins 1, 2 and 3 and runs on to the last cell's content edge.
function StepMarker({ step }: { step: number }) {
  const rule = step === 1 ? "right-0 left-8" : step === 3 ? "right-8 left-0" : "inset-x-0";
  return (
    <div className="relative mb-4 lg:-mx-8 lg:px-8">
      <span data-step-rule className={`absolute top-1/2 h-px bg-white/[0.07] max-lg:hidden ${rule}`} />
      <span data-step className={`relative inline-flex size-6 items-center justify-center rounded-full border ${LINE} bg-[#08080d] text-[12px] tabular-nums ${DIM}`}>{step}</span>
    </div>
  );
}

// Copy in a 320px column beside a tall, narrow mock. From lg an aside fills the rest of the column, edge to edge.
// A wide mock keeps the copy above it until xl, and runs to the section's right edge.
function Split({ section, mock, side, wide }: { section: Section; mock: React.ReactNode; side: "left" | "right"; wide?: boolean }) {
  const columns = wide ? "xl:grid-cols-[320px_minmax(0,1fr)]" : side === "left" ? "lg:grid-cols-[320px_minmax(0,1fr)]" : "lg:grid-cols-[minmax(0,1fr)_320px]";
  const rule = wide ? "max-xl:border-b xl:border-r" : side === "left" ? "max-lg:border-b lg:border-r" : "max-lg:border-b lg:order-2 lg:border-l";
  return (
    <div className={`grid ${columns}`}>
      <div className={`min-w-0 ${LINE} p-8 sm:p-10 lg:flex lg:flex-col ${rule}`}>
        <SectionCopy section={section} />
        <SectionBody section={section} className="mt-5" />
        {section.kind === "split" && section.aside ? <div className="mt-8 lg:-mx-10 lg:-mb-10 lg:flex lg:flex-1 lg:flex-col">{section.aside}</div> : null}
        {section.kind === "split" && section.caption ? <div className="mt-8 xl:mt-auto xl:pt-8">{[section.caption].flat().map(caption => <div key={caption.title} className={`border-t ${LINE} py-8 last:pb-0`}><CaptionText caption={caption} /></div>)}</div> : null}
      </div>
      <div className={`min-w-0 self-center p-3 sm:p-6 ${wide ? "pr-0 sm:pr-0" : side === "left" ? "" : "lg:order-1"}`}>{mock}</div>
    </div>
  );
}

function FeatureSection({ section }: { section: Section }) {
  if (section.kind === "split") return <section className={`border-b ${LINE}`}><Split section={section} mock={section.mock} side={section.side} wide={section.wide} /></section>;
  return (
    <section className={`border-b ${LINE}`}>
      <SectionHead section={section} />
      {section.kind === "stage" ? <><Stage mock={section.mock} caption={section.caption} />{section.cells ? <CaptionGrid cells={section.cells} /> : null}</>
        : section.kind === "cells" ? <CaptionGrid cells={section.cells} first plain={section.plain} />
        : section.kind === "diagram" ? <>
          <div className={`border-b ${LINE} px-8 py-12 sm:px-10 sm:py-16`}>{section.diagram}</div>
          {"cells" in section ? <CaptionGrid cells={section.cells} first /> : "captions" in section ? <div className="grid sm:grid-cols-2">
            {section.captions.map((caption, i) => <div key={caption.title} className={`${LINE} px-8 py-10 sm:px-10 ${i === 0 ? "max-sm:border-b sm:border-r" : ""}`}><CaptionText caption={caption} /></div>)}
          </div> : <div className="grid items-center lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <div className="px-8 pt-10 sm:px-10 lg:py-12"><CaptionText caption={section.caption} /></div>
            <div aria-hidden inert className="min-w-0 px-8 py-10 sm:px-10 lg:py-12">{section.mock}</div>
          </div>}
        </>
        : <TabList tabs={section.tabs} />}
    </section>
  );
}

export function FeaturePageView({ page, content }: { page: FeaturePage; content: FeaturePageContent }) {
  const neighbours = content.neighbours.map((slug) => featurePages.find((item) => item.slug === slug)!);
  return (
    <div className={`${inter.variable} ${mono.variable}`}>
      <div className={`grid grid-cols-[minmax(0,1fr)] items-center gap-x-12 gap-y-10 border-b ${LINE} px-8 py-20 sm:px-10 sm:py-28 lg:grid-cols-[minmax(0,1fr)_auto]`}>
        <div>
          <p className={`mb-6 ${LABEL}`}>{page.title}</p>
          <h1 className="max-w-[18ch] text-4xl font-[450] leading-[1.08] tracking-[-0.035em] text-balance sm:text-[56px]">{content.h1}</h1>
          <p className="mt-6 max-w-[52ch] text-[17px] leading-[1.65] text-[#c6cad3]">{page.description}</p>
        </div>
        {content.hero ? <div aria-hidden inert className="min-w-0">{content.hero}</div> : null}
      </div>
      {content.sections.map((section) => <FeatureSection key={section.title} section={section} />)}
      <section aria-labelledby="details" className={`border-b ${LINE}`}>
        <h2 id="details" className={`border-b ${LINE} px-8 py-6 text-[14px] font-[520] text-[#c6cad3] sm:px-10`}>Details</h2>
        <dl>
          {content.details.map((group) => (
            <div key={group.label} className={`grid border-b ${LINE} last:border-b-0 lg:grid-cols-[220px_1fr]`}>
              <dt className={`px-8 pt-6 text-[14px] text-[#f2f3f5] sm:px-10 lg:border-r ${LINE} lg:py-6`}>{group.label}</dt>
              <dd className={`flex flex-wrap gap-x-6 gap-y-2 px-8 py-6 text-[15px] ${DIM} max-lg:pt-3 sm:px-10`}>
                {group.items.map((item) => <span key={item}><Inline text={item} /></span>)}
              </dd>
            </div>
          ))}
        </dl>
      </section>
      <div className={`flex flex-col items-start justify-between gap-8 border-b ${LINE} px-8 py-14 sm:flex-row sm:items-center sm:px-10`}>
        <div>
          <p className={`mb-3 ${LABEL}`}>Docs</p>
          <a href={content.docs.href} className="group inline-flex items-center gap-3 text-[24px] font-[480] leading-snug tracking-[-0.025em] text-[#f2f3f5]">
            {content.docs.label}
            <ArrowRight aria-hidden className="size-5 text-[#8f94a1] transition-transform group-hover:translate-x-0.5 group-hover:text-white" />
          </a>
          {content.start ? <p className="mt-4"><a href={content.start.href} className={LINK}>{content.start.label} <ArrowRight aria-hidden className="size-4" /></a></p> : null}
        </div>
        <GitHubButton label="View on GitHub" />
      </div>
      <nav aria-label="More features" className="grid sm:grid-cols-2">
        {neighbours.map((item, i) => (
          <Link key={item.slug} href={`/features/${item.slug}`} className={`group min-w-0 ${LINE} p-8 transition-colors hover:bg-white/[0.02] sm:p-10 ${i === 0 ? "max-sm:border-b sm:border-r" : ""}`}>
            <span className="flex items-center justify-between gap-4 text-[15px] font-[520] text-[#f2f3f5]">
              {item.title}
              <ArrowRight aria-hidden className="size-4 text-[#8f94a1] transition-transform group-hover:translate-x-0.5 group-hover:text-white" />
            </span>
            <span className={`mt-2 block text-[15px] leading-relaxed ${DIM}`}>{item.tagline}</span>
          </Link>
        ))}
      </nav>
    </div>
  );
}
