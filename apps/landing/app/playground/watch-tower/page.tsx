import type { Metadata } from "next";
import { Geist_Mono, Inter } from "next/font/google";
import Link from "next/link";
import { crops, WatchTowerPreview } from "@/components/product-preview/watch-tower";

const inter = Inter({ subsets: ["latin"], variable: "--font-preview-sans" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-preview-mono" });
export const metadata: Metadata = { title: "Watch Tower playground · Convoy", robots: { index: false, follow: false } };
const stages = ["TeamStage"];

export default function WatchTowerPlaygroundPage() {
  return <main className={`${inter.variable} ${mono.variable} mx-auto max-w-[1120px] px-3 py-8 sm:px-6 sm:py-12`}>
    <header className="mb-8"><Link href="/playground" className="text-xs text-[#8f94a1] hover:text-white">Convoy playground</Link><h1 className="mt-2 text-2xl font-medium">Watch Tower preview</h1><p className="mt-3 text-sm text-[#8f94a1]">The homepage crop of the attention sections, then the crops on the Watch Tower feature page.</p></header>
    <section className="overflow-hidden rounded-xl border border-white/10 bg-[#151418] p-4 sm:p-8">
      <h2 className="text-xl font-medium">See which runs need you</h2><p className="mt-3 mb-8 text-[15px] text-[#a8a5ae]">Questions, failed runs and finished work across your projects.</p>
      <WatchTowerPreview crop />
    </section>
    {[crops.TeamStage].map((Scene, i) => <div key={i} className="mt-4 h-[720px] overflow-hidden rounded-xl border border-white/10"><Scene /></div>)}
    <div className="mt-4 grid gap-4 lg:grid-cols-2">
      {Object.entries(crops).filter(([name]) => !stages.includes(name)).map(([name, Crop]) => { const Fragment = Crop as () => React.ReactNode; return <div key={name} className="flex min-h-[340px] items-center justify-center overflow-hidden rounded-xl border border-white/10 p-4"><Fragment /></div>; })}
    </div>
  </main>;
}
