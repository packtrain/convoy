import type { Metadata } from "next";
import { Inter } from "next/font/google";
import Link from "next/link";
import { BulkSelection, EditingSubtask, FindTaskPreview, MoveToBacklogMenu, ProjectOrganizationPreview, TaskFieldsRows } from "@/components/product-preview/project-organization";

const inter = Inter({ subsets: ["latin"], variable: "--font-preview-sans" });
export const metadata: Metadata = { title: "Project organization playground · Convoy", robots: { index: false, follow: false } };

export default function ProjectOrganizationPlaygroundPage() {
  return <main className={`${inter.variable} mx-auto max-w-[1200px] px-3 py-8 sm:px-6 sm:py-12`}>
    <header className="mb-8"><Link href="/playground" className="text-xs text-[#8f94a1] hover:text-white">Convoy playground</Link><h1 className="mt-2 text-2xl font-medium">Project organization preview</h1></header>
    <section className="overflow-hidden rounded-xl border border-white/10 bg-[#151418]">
      <div className="p-6 sm:p-8"><h2 className="text-2xl font-medium">Keep tasks, files and pull requests together.</h2><p className="mt-3 max-w-2xl text-[15px] leading-6 text-[#a8a5ae]">Plan work in Lists, break it into subtasks, and switch between Table and Board views. Keep the context on the task.</p></div>
      <div className="h-[560px] border-t border-white/10"><ProjectOrganizationPreview /></div>
    </section>
    <p className="mt-5 text-xs leading-5 text-[#8f94a1]">Switch views, search tasks and open their details. This is the same project view used in the hero. All changes stay in the preview.</p>
    {/* Crops used on the Tasks and lists feature page. */}
    <h2 className="mt-12 text-lg font-medium">Feature page crops</h2>
    <div className="mt-4 h-[620px] overflow-hidden rounded-xl border border-white/10"><FindTaskPreview /></div>
    <div className="mt-4 grid gap-4 lg:grid-cols-2">
      {[<MoveToBacklogMenu key="move" />, <TaskFieldsRows key="fields" />, <EditingSubtask key="edit" />, <BulkSelection key="bulk" />].map(crop => <div key={crop.key} className="flex h-[300px] items-center justify-center overflow-hidden rounded-xl border border-white/10 px-4">{crop}</div>)}
    </div>
  </main>;
}
