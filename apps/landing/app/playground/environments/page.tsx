import type { Metadata } from "next";
import { Geist_Mono, Inter } from "next/font/google";
import Link from "next/link";
import { crops, EnvironmentsPreview } from "@/components/product-preview/environments";

const inter = Inter({ subsets: ["latin"], variable: "--font-preview-sans" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-preview-mono" });
export const metadata: Metadata = { title: "Environments playground · Convoy", robots: { index: false, follow: false } };
const stages = ["DirectoryStage", "TuiStage"];

export default function EnvironmentsPlaygroundPage() {
  return <main className={`${inter.variable} ${mono.variable} mx-auto max-w-[1120px] px-3 py-8 sm:px-6 sm:py-12`}>
    <header className="mb-8"><Link href="/playground" className="text-xs text-[#8f94a1] hover:text-white">Convoy playground</Link><h1 className="mt-2 text-2xl font-medium">Environments preview</h1><p className="mt-3 text-sm text-[#8f94a1]">The homepage TUI preview, then the crops on the Environments feature page.</p></header>
    <EnvironmentsPreview />
    <h2 className="mt-12 text-lg font-medium">Feature page crops</h2>
    {[crops.DirectoryStage, crops.TuiStage].map((Scene, i) => <div key={i} className="mt-4 overflow-hidden rounded-xl border border-white/10"><Scene /></div>)}
    <div className="mt-4 grid gap-4 lg:grid-cols-2">
      {Object.entries(crops).filter(([name]) => !stages.includes(name)).map(([name, Crop]) => { const Fragment = Crop as () => React.ReactNode; return <div key={name} className="flex min-h-[340px] items-center justify-center overflow-hidden rounded-xl border border-white/10 p-4"><Fragment /></div>; })}
    </div>
  </main>;
}
