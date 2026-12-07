import type { Metadata } from "next";
import { Geist_Mono, Inter } from "next/font/google";
import Link from "next/link";
import { crops } from "@/components/product-preview/multi-agent-work";

const inter = Inter({ subsets: ["latin"], variable: "--font-preview-sans" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-preview-mono" });
export const metadata: Metadata = { title: "Multi-agent work playground · Convoy", robots: { index: false, follow: false } };
const tall = ["TeamDiagram", "ReviewLoop", "WorkflowStage", "BashStep", "WaitStep", "ParallelLane"];

export default function MultiAgentWorkPlaygroundPage() {
  return <main className={`${inter.variable} ${mono.variable} mx-auto max-w-[1120px] px-3 py-8 sm:px-6 sm:py-12`}>
    <header className="mb-8"><Link href="/playground" className="text-xs text-[#8f94a1] hover:text-white">Convoy playground</Link><h1 className="mt-2 text-2xl font-medium">Multi-agent work crops</h1><p className="mt-3 text-sm text-[#8f94a1]">The crops on the Multi-agent work feature page.</p></header>
    {[crops.TeamDiagram, crops.ReviewLoop].map((Diagram, i) => <div key={i} className="mt-4 rounded-xl border border-white/10 p-4 sm:p-8"><Diagram /></div>)}
    {[crops.WorkflowStage, crops.BashStep, crops.WaitStep, crops.ParallelLane].map((Scene, i) => <div key={i} className="mt-4 h-[620px] overflow-hidden rounded-xl border border-white/10"><Scene /></div>)}
    <div className="mt-4 grid gap-4 lg:grid-cols-2">
      {Object.entries(crops).filter(([name]) => !tall.includes(name)).map(([name, Crop]) => { const Fragment = Crop as () => React.ReactNode; return <div key={name} className="flex min-h-[340px] items-center justify-center overflow-hidden rounded-xl border border-white/10 p-4"><Fragment /></div>; })}
    </div>
  </main>;
}
