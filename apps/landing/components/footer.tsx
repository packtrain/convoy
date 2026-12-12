import Link from "next/link";
import { GitHubIcon } from "@/components/header";
import { Logo } from "@/components/logo";
import { site } from "@/lib/copy";

// Monochrome brand marks from Simple Icons (CC0), 24×24.
const community = [
  { label: "Discord", href: "https://discord.gg/ZQqHPae46S", path: "M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z" },
  { label: "X", href: "https://x.com/convoybuild", path: "M14.234 10.162 22.977 0h-2.072l-7.591 8.824L7.251 0H.258l9.168 13.343L.258 24H2.33l8.016-9.318L16.749 24h6.993zm-2.837 3.299-.929-1.329L3.076 1.56h3.182l5.965 8.532.929 1.329 7.754 11.09h-3.182z" },
  { label: "YouTube", href: "https://www.youtube.com/@useconvoy", path: "M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" },
];
const ICON_LINK = "inline-flex items-center gap-1.5 transition-colors hover:text-[#f7f8f8]";

/* Nothing but the wordmark on flat bg, with © / email in a bottom strip;
   wordmark and strip align to the page's 1200px column. */
export function Footer({ bg = "#07070b", email = "team@convoy.build" }: { bg?: string; email?: string }) {
  return (
    <footer className="relative overflow-hidden border-t border-white/[0.06]" style={{ background: bg }}>
      {/* The wordmark spans the page's 1200px column so its edges meet the column
          hairlines above; max-h still keeps it inside the footer — the SVG's default
          preserveAspectRatio scales the artwork down instead of cropping it. */}
      <Logo
        aria-hidden
        className="pointer-events-none absolute bottom-[84px] left-1/2 max-h-[calc(100%-8rem)] w-full max-w-[1200px] -translate-x-1/2 text-white/[0.04] [--lm-wave:#fff]"
      />
      <div className="h-[340px]" />
      <div className="relative border-t border-white/[0.06]">
        <div className="mx-auto flex max-w-[1200px] flex-wrap items-center gap-x-10 gap-y-2 px-6 py-5 text-[13px] text-[#8a8f98]">
          <p>© 2026</p>
          <p>
            <a href={`mailto:${email}`} className="transition-colors hover:text-[#f7f8f8]">
              {email}
            </a>
          </p>
          <nav aria-label="Resources" className="ml-auto flex flex-wrap gap-x-6 gap-y-2">
            <Link href="/changelog" className="transition-colors hover:text-[#f7f8f8]">Changelog</Link>
            <a href={`${site.docsUrl}docs`} className="transition-colors hover:text-[#f7f8f8]">Documentation</a>
            <a href={site.repoUrl} className={ICON_LINK}><GitHubIcon className="size-3.5" />GitHub</a>
            {community.map(({ label, href, path }) => (
              <a key={href} href={href} className={ICON_LINK}>
                <svg viewBox="0 0 24 24" fill="currentColor" className="size-3.5" aria-hidden><path d={path} /></svg>
                {label}
              </a>
            ))}
          </nav>
        </div>
      </div>
    </footer>
  );
}
