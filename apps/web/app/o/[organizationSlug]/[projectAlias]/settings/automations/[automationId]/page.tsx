import { AutomationSettingsPage } from "@/components/blocks/automations";

export default async function AutomationDetailPage({ params }: { params: Promise<{ automationId: string }> }) {
  const { automationId } = await params;
  return <AutomationSettingsPage key={automationId} mode="detail" automationId={automationId} />;
}
