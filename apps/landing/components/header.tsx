import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { FeaturesMenu } from "@/components/features-menu";
import { Logo } from "@/components/logo";
import { MobileMenu } from "@/components/mobile-menu";
import { site } from "@/lib/copy";
import { featurePages } from "@/lib/features";

export const GLASS_PILL = "group inline-flex cursor-pointer items-center rounded-full border border-white/15 bg-white/[0.04] font-[510] text-[#f2f3f5] backdrop-blur-md transition-[background-color,border-color,transform] duration-150 ease-[var(--ease-out)] hover:border-white/25 hover:bg-white/[0.08] active:scale-[0.97] motion-reduce:active:scale-[1]";

export function GitHubIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden>
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

export function GitHubButton({ label }: { label: string }) {
  return (
    <a
      href={site.repoUrl}
      className={`${GLASS_PILL} h-11 gap-2.5 pr-4 pl-5 text-[14px]`}
    >
      <GitHubIcon className="size-[18px]" /> {label}
      <ArrowRight aria-hidden className="size-4 transition-transform duration-200 ease-[var(--ease-out)] group-hover:translate-x-0.5" />
    </a>
  );
}

// Section links are root-relative, so they work from every page; on the homepage they only scroll.
const links = [
  { href: "/#product", label: "Product" },
  { href: "/#agents", label: "Agents" },
  { href: "/#features", label: "Features" },
  { href: "/changelog", label: "Changelog" },
  { href: `${site.docsUrl}docs`, label: "Docs" },
];

// Full header height plus padding, so the whole box is clickable, not just the text.
const LINK = "flex h-[61px] items-center px-3.5 transition-colors hover:text-[#f2f3f5]";

export function Header() {
  return (
    <header className="sticky top-0 z-40 border-b border-white/[0.07] bg-[#08080d]/85 backdrop-blur-md">
      <nav className="relative mx-auto flex h-[61px] max-w-[1200px] items-center px-6">
        <Link href="/" aria-label="Convoy">
          {/* Nudged down so the C's top and the baseline sit evenly; the box also holds the y's tail. */}
          <Logo className="h-[25px] w-auto translate-y-[2px] text-[#f2f3f5]" />
        </Link>
        <div className="ml-[26px] hidden items-center text-[14px] leading-5 text-[#8f94a1] md:flex">
          {links.map((link) =>
            link.label === "Features" ? (
              <FeaturesMenu key={link.label} pages={featurePages} className={LINK} />
            ) : (
              <Link key={link.label} href={link.href} className={LINK}>{link.label}</Link>
            ),
          )}
        </div>
        <div className="ml-auto flex items-center gap-1 max-md:-mr-2">
          {/* Below 768px the pill shrinks to the mark alone. */}
          <a href={site.repoUrl} aria-label="View on GitHub" className={`${GLASS_PILL} h-8 gap-2 px-3.5 text-[12px] max-md:size-9 max-md:justify-center max-md:border-transparent max-md:bg-transparent max-md:px-0 max-md:backdrop-blur-none`}>
            <GitHubIcon className="size-4 max-md:size-5" /> <span className="max-md:hidden">View on GitHub</span>
          </a>
          <MobileMenu links={links} pages={featurePages} />
        </div>
      </nav>
    </header>
  );
}
