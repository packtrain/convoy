import { notFound } from "next/navigation";
import { meta, Shell } from "@/app/changelog/entries";
import { FeaturePageView, type FeaturePageContent } from "@/components/feature-page";
import { featurePages } from "@/lib/features";
import { agentThreads } from "./agent-threads";
import { agentsAndSkills } from "./agents-and-skills";
import { checksAndEvidence } from "./checks-and-evidence";
import { environments } from "./environments";
import { multiAgentWork } from "./multi-agent-work";
import { plansAndArtifacts } from "./plans-and-artifacts";
import { pullRequests } from "./pull-requests";
import { tasksAndLists } from "./tasks-and-lists";
import { watchTower } from "./watch-tower";

// Feature pages. Spec: docs/specs/landing-feature-pages.md.
const content: Record<string, FeaturePageContent> = { "tasks-and-lists": tasksAndLists, "plans-and-artifacts": plansAndArtifacts, "agent-threads": agentThreads, environments, "agents-and-skills": agentsAndSkills, "multi-agent-work": multiAgentWork, "checks-and-evidence": checksAndEvidence, "watch-tower": watchTower, "pull-requests": pullRequests };

export const dynamicParams = false;

export function generateStaticParams() {
  return featurePages.map(({ slug }) => ({ slug }));
}

const find = async (params: PageProps<"/features/[slug]">["params"]) => {
  const { slug } = await params;
  return featurePages.find((page) => page.slug === slug) ?? notFound();
};

export async function generateMetadata({ params }: PageProps<"/features/[slug]">) {
  const page = await find(params);
  return meta(`${page.title} | Convoy`, `/features/${page.slug}`, page.description);
}

export default async function FeaturePage({ params }: PageProps<"/features/[slug]">) {
  const page = await find(params);
  return <Shell><FeaturePageView page={page} content={content[page.slug]} /></Shell>;
}
