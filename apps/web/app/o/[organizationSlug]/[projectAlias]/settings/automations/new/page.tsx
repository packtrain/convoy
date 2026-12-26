import { AutomationSettingsPage } from "@/components/blocks/automations";

export default async function NewAutomationPage({ searchParams }: { searchParams: Promise<{ template?: string | string[] }> }) {
  const { template } = await searchParams;
  return <AutomationSettingsPage mode="create" template={typeof template === "string" ? template : undefined} />;
}
