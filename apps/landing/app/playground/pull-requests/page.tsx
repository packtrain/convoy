import type { Metadata } from "next";
import { Geist_Mono, Inter } from "next/font/google";
import Link from "next/link";
import { crops } from "@/components/product-preview/pull-request";

const inter = Inter({ subsets: ["latin"], variable: "--font-preview-sans" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-preview-mono" });
export const metadata: Metadata = { title: "Pull requests playground · Convoy", robots: { index: false, follow: false } };
const stages = [crops.GuideStage, crops.ReviewStage, crops.WatchStage];

export default function PullRequestsPlaygroundPage() {
  return <main className={`${inter.variable} ${mono.variable} mx-auto max-w-[1120px] px-3 py-8 sm:px-6 sm:py-12`}>
    <header className="mb-8"><Link href="/playground" className="text-xs text-[#8f94a1] hover:text-white">Convoy playground</Link><h1 className="mt-2 text-2xl font-medium">Pull requests crops</h1><p className="mt-3 text-sm text-[#8f94a1]">The crops on the Pull requests feature page.</p></header>
    {stages.map((Scene, i) => <div key={i} className="mt-4 h-[720px] overflow-hidden rounded-xl border border-white/10"><Scene /></div>)}
    <div className="mt-4"><crops.Browser /></div>
    <div className="mt-4 grid gap-4 lg:grid-cols-2">
      {Object.entries(crops).filter(([, Crop]) => !stages.includes(Crop) && Crop !== crops.Browser).map(([name, Crop]) => { const Fragment = Crop as () => React.ReactNode; return <div key={name} className="flex min-h-[340px] items-center justify-center overflow-hidden rounded-xl border border-white/10 p-4"><Fragment /></div>; })}
    </div>
  </main>;
}
