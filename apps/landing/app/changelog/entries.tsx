import type { Metadata } from "next";
import type { ReactNode } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Link from "next/link";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { Footer } from "@/components/footer";
import { Header } from "@/components/header";
import { changelog, pageCount, pageEntries, pageNumbers, type ChangelogEntry } from "@/lib/changelog";
import { site } from "@/lib/copy";
import { Screenshot } from "./screenshot";

// List pages, entry pages and pagination. Layout and format: docs/specs/landing-changelog.md.
const LINE = "border-white/[0.07]";
const description = "What changed in Convoy, day by day: new features, improvements and fixes.";
const pageHref = (page: number) => (page === 1 ? "/changelog" : `/changelog/page/${page}`);

// A page's own openGraph replaces the root's, file-convention image included, so the card is named here.
const card = { url: "/opengraph-image.png", width: 1200, height: 630, alt: readFileSync(join(process.cwd(), "app", "opengraph-image.alt.txt"), "utf8") };

export const meta = (title: string, url: string, text = description): Metadata => ({
  title,
  description: text,
  alternates: { canonical: url },
  openGraph: { type: "website", url, siteName: site.name, title, description: text, locale: "en_US", images: [card] },
  twitter: { card: "summary_large_image", title, description: text, images: [card.url] },
});

export const listMetadata = (page: number) =>
  meta(page === 1 ? "Changelog | Convoy" : `Changelog, page ${page} | Convoy`, pageHref(page));

export const entryMetadata = (entry: ChangelogEntry) =>
  meta(`${entry.title} | Convoy changelog`, `/changelog/${entry.date}`, entry.summary);

const formatDate = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" });

// Odd segments between backticks are code.
function Inline({ text }: { text: string }) {
  return text.split("`").map((part, i) =>
    i % 2 ? <code key={i} className="box-decoration-clone border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[13px] text-[#c6cad3]">{part}</code> : part,
  );
}

export function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="bg-[#08080d] text-[#f2f3f5]">
      <Header />
      <main className={`mx-auto max-w-[1200px] border-x ${LINE}`}>{children}</main>
      <Footer />
    </div>
  );
}

// CSS size from the file header, so a shot keeps its own aspect ratio: a 1x GIF, or a 2x PNG's IHDR.
function cssSize(src: string) {
  const bytes = readFileSync(join(process.cwd(), "public", src));
  if (src.endsWith(".gif")) return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  return { width: bytes.readUInt32BE(16) / 2, height: bytes.readUInt32BE(20) / 2 };
}

function Entry({ entry, standalone = false }: { entry: ChangelogEntry; standalone?: boolean }) {
  const Title = standalone ? "h1" : "h2";
  return (
    <article id={entry.date} className={`grid scroll-mt-[61px] border-b ${LINE} last:border-b-0 lg:grid-cols-[220px_minmax(0,1fr)]`}>
      <div className={`border-b ${LINE} px-8 py-6 sm:px-10 lg:border-r lg:border-b-0 lg:px-6 lg:py-10`}>
        <time dateTime={entry.date} className="block font-mono text-[12px] tracking-wider text-[#8f94a1] uppercase lg:sticky lg:top-[calc(61px+2.5rem)]">
          {formatDate(entry.date)}
        </time>
      </div>
      <div className="min-w-0 px-8 py-10 sm:px-10">
        <Title className="text-[28px] font-[450] leading-[1.15] tracking-[-0.03em] text-balance sm:text-[32px]">
          {standalone ? entry.title : (
            <Link href={`/changelog/${entry.date}`} className="hover:underline hover:decoration-white/30 hover:underline-offset-4">{entry.title}</Link>
          )}
        </Title>
        <p className="mt-5 max-w-[68ch] text-[16px] leading-[1.65] text-[#c6cad3]">{entry.summary}</p>
        {entry.image ? (
          <Screenshot src={entry.image.src} alt={entry.image.alt} {...cssSize(entry.image.src)} />
        ) : null}
        {entry.features?.map((feature) => (
          <div key={feature.image.src} className="mt-10">
            <p className="max-w-[68ch] text-[16px] leading-[1.65] text-[#c6cad3]"><Inline text={feature.text} /></p>
            <Screenshot src={feature.image.src} alt={feature.image.alt} {...cssSize(feature.image.src)} />
          </div>
        ))}
        {entry.sections.map((section) => (
          <section key={section.heading} className="mt-8">
            <h3 className="text-[14px] font-[520] text-[#f2f3f5]">{section.heading}</h3>
            <ul className="mt-3 max-w-[68ch] list-disc space-y-2 pl-5 text-[15px] leading-relaxed text-[#8f94a1] marker:text-white/25">
              {section.items.map((item) => <li key={item}><Inline text={item} /></li>)}
            </ul>
          </section>
        ))}
      </div>
    </article>
  );
}

const BUTTON = "inline-flex h-8 items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.04] px-3.5 text-[12px] font-[510]";
const NUMBER = "inline-flex size-8 items-center justify-center rounded-full text-[12px]";

function Pagination({ page, count }: { page: number; count: number }) {
  const step = (to: number, rel: "prev" | "next", label: ReactNode) =>
    to >= 1 && to <= count ? (
      <Link href={pageHref(to)} rel={rel} className={`${BUTTON} text-[#f2f3f5] transition-colors hover:border-white/25 hover:bg-white/[0.08]`}>{label}</Link>
    ) : (
      <span aria-disabled="true" className={`${BUTTON} text-[#f2f3f5] opacity-40`}>{label}</span>
    );
  return (
    <nav aria-label="Changelog pages" className="flex flex-col items-center gap-4 px-8 py-8 sm:px-10">
      <div className="grid w-full grid-cols-[1fr_auto_1fr] items-center gap-4">
        <div>{step(page - 1, "prev", <><ArrowLeft aria-hidden className="size-3.5" /> Previous</>)}</div>
        <span className="text-[13px] text-[#8f94a1]">Page {page} of {count}</span>
        <div className="justify-self-end">{step(page + 1, "next", <>Next <ArrowRight aria-hidden className="size-3.5" /></>)}</div>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-1">
        {pageNumbers(page, count).map((n, i) =>
          n === "gap" ? <span key={`gap-${i}`} className={`${NUMBER} text-[#6f7480]`}>…</span>
          : n === page ? <span key={n} aria-current="page" className={`${NUMBER} bg-white/[0.08] text-[#f2f3f5]`}>{n}</span>
          : <Link key={n} href={pageHref(n)} className={`${NUMBER} text-[#8f94a1] transition-colors hover:bg-white/[0.04] hover:text-[#f2f3f5]`}>{n}</Link>,
        )}
      </div>
    </nav>
  );
}

export function ChangelogList({ page }: { page: number }) {
  const count = pageCount(changelog);
  return (
    <Shell>
      <div className={`border-b ${LINE} px-8 py-20 sm:px-10 sm:py-24`}>
        <h1 className="text-4xl font-[450] leading-[1.08] tracking-[-0.035em] sm:text-[48px]">Changelog</h1>
      </div>
      {pageEntries(page, changelog).map((entry) => <Entry key={entry.date} entry={entry} />)}
      {count > 1 ? <Pagination page={page} count={count} /> : null}
    </Shell>
  );
}

export function ChangelogEntryPage({ entry }: { entry: ChangelogEntry }) {
  return (
    <Shell>
      <div className={`border-b ${LINE} px-8 py-5 sm:px-10 lg:px-6`}>
        <Link href="/changelog" className="inline-flex items-center gap-2 text-[13px] text-[#c6cad3] transition-colors hover:text-white">
          <ArrowLeft aria-hidden className="size-4" />Back to changelog
        </Link>
      </div>
      <Entry entry={entry} standalone />
    </Shell>
  );
}
