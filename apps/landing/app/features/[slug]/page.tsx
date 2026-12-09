import { notFound } from "next/navigation";
import { meta, Shell } from "@/app/changelog/entries";
import { FeaturePageView, type FeaturePageContent } from "@/components/feature-page";
import { featurePages, featurePagesEnabled } from "@/lib/features";
import { agentThreads } from "./agent-threads";
import { agentsAndSkills } from "./agents-and-skills";
import { checksAndEvidence } from "./checks-and-evidence";
import { environments } from "./environments";
import { multiAgentWork } from "./multi-agent-work";
import { plansAndArtifacts } from "./plans-and-artifacts";
import { pullRequests } from "./pull-requests";
import { tasksAndLists } from "./tasks-and-lists";
import { watchTower } from "./watch-tower";

// Feature pages, built only with LANDING_FEATURE_PAGES=1; pages without content are stubs. Spec: docs/specs/landing-feature-pages.md.
const content: Record<string, FeaturePageContent> = { "tasks-and-lists": tasksAndLists, "plans-and-artifacts": plansAndArtifacts, "agent-threads": agentThreads, environments, "agents-and-skills": agentsAndSkills, "multi-agent-work": multiAgentWork, "checks-and-evidence": checksAndEvidence, "watch-tower": watchTower, "pull-requests": pullRequests };
const LINE = "border-white/[0.07]";

export const dynamicParams = false;

export function generateStaticParams() {
  return featurePagesEnabled ? featurePages.map(({ slug }) => ({ slug })) : [];
}

const find = async (params: PageProps<"/features/[slug]">["params"]) => {
  const { slug } = await params;
  return (featurePagesEnabled && featurePages.find((page) => page.slug === slug)) || notFound();
};

export async function generateMetadata({ params }: PageProps<"/features/[slug]">) {
  const page = await find(params);
  return meta(`${page.title} | Convoy`, `/features/${page.slug}`, page.description ?? `${page.tagline}.`);
}

export default async function FeaturePage({ params }: PageProps<"/features/[slug]">) {
  const page = await find(params);
  if (content[page.slug]) return <Shell><FeaturePageView page={page} content={content[page.slug]} /></Shell>;
  return (
    <Shell>
      <div className={`border-b ${LINE} px-8 py-20 sm:px-10 sm:py-24`}>
        <h1 className="text-4xl font-[450] leading-[1.08] tracking-[-0.035em] sm:text-[48px]">{page.title}</h1>
        <p className="mt-6 max-w-[52ch] text-[17px] leading-[1.65] text-[#c6cad3]">{page.tagline}.</p>
      </div>
      {page.blocks?.map((block) => (
        <section key={block} className={`border-b ${LINE} px-8 py-10 last:border-b-0 sm:px-10`}>
          <h2 className="text-[24px] font-[480] leading-snug tracking-[-0.025em]">{block}</h2>
          <p className="mt-3 text-[15px] text-[#6f7480]">Copy and preview to come.</p>
        </section>
      ))}
    </Shell>
  );
}
