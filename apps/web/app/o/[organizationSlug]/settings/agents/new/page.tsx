import { AgentEditorPage } from "@/components/blocks/organization/settings/agents/agent-editor-page";

export default async function NewAgentPage({ searchParams }: { searchParams: Promise<{ starter?: string | string[] }> }) {
  const { starter } = await searchParams;
  return <AgentEditorPage mode="create" starter={typeof starter === "string" ? starter : undefined} />;
}
