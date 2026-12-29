"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Check, ChevronRight, X, Zap } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { AutomationRequest } from "@/convex/integrations/lib/validators";
import { TRIGGER_CATALOG } from "@/convex/lib/contracts/automations";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { showConvexErrorToast } from "@/lib/errors";
import { editsText, visible, visibleName } from "@/lib/integrations/naming";
import { AppLink, appRoute } from "@/lib/navigation";
import { CardBody, Row, useSettled } from "../approvals/approval-card";
import { OutsideTextWarning, ToolNames } from "./tool-names";

const titleOf = (requests: AutomationRequest[]) =>
  `Let ${requests.length === 1 ? `“${visibleName(requests[0].name)}”` : "these automations"} make changes without asking?`;

type CardProps = {
  requests: AutomationRequest[];
  disabled?: boolean;
  /** Changes with whatever is around the card and can move its buttons. */
  around: string;
};

/** What an agent asked for its automations. One click answers for all of them (docs/specs/connectors.md#when-an-agent-asks). */
function AutomationRequestCard({ requests, disabled = false, around }: CardProps) {
  const decide = useMutation(api.integrations.automationTools.decide);
  const [busy, setBusy] = useState(false);
  // Any other request or edit: the next click must not answer for what nobody read.
  const settled = useSettled(disabled ? null : JSON.stringify([requests.map(({ automationId, review }) => [automationId, review]), around]));
  const deletes = requests.some(({ tools }) => tools.some((tool) => tool.destructive));
  const off = !settled || busy;
  async function answer(allow: boolean) {
    setBusy(true);
    try {
      await decide({ items: requests.map(({ automationId, review }) => ({ automationId, review })), allow });
    } catch (error) {
      showConvexErrorToast(error, "Could not save your decision");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex max-h-[45dvh] min-w-0 flex-col overflow-y-auto rounded-lg border border-border bg-card p-3 text-xs">
      <div className="mb-2 flex shrink-0 flex-wrap items-center gap-2 text-sm font-medium">
        <div className="flex min-w-0 gap-2">
          <span className="flex h-5 shrink-0 items-center"><Zap className="size-4" /></span>
          <span className="min-w-0 [overflow-wrap:anywhere]">{titleOf(requests)}</span>
        </div>
        {/* Also here, because the tool that can may be out of view. */}
        {deletes && <Badge variant="destructive">Can delete or overwrite</Badge>}
      </div>
      <CardBody label="What they may change">
        <div className="space-y-3 text-sm">
          {requests.map(({ automationId, name, tools, paused, outsideAuthors }) => (
            <div key={automationId} className="space-y-1.5">
              {requests.length > 1 && <p className="font-medium [overflow-wrap:anywhere]">{visibleName(name)}</p>}
              <ToolNames tools={tools} />
              {paused && <p className="text-warning-foreground [overflow-wrap:anywhere]">{visible(editsText(paused))}. Allow also approves that.</p>}
              {outsideAuthors && <OutsideTextWarning />}
            </div>
          ))}
        </div>
        <Details requests={requests} />
      </CardBody>
      <div className="mt-1 flex shrink-0 flex-wrap items-center gap-2">
        <Button size="sm" variant={deletes ? "destructive" : "default"} disabled={off} onClick={() => void answer(true)}>
          <Check /> Allow
        </Button>
        <Button size="sm" variant="outline" disabled={off} onClick={() => void answer(false)}>
          <X /> Decline
        </Button>
      </div>
    </div>
  );
}

function Details({ requests }: { requests: AutomationRequest[] }) {
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex items-center gap-1 rounded py-1 text-muted-foreground hover:text-foreground">
        <ChevronRight className="size-3.5 shrink-0 group-data-[state=open]:rotate-90" />
        Details
      </CollapsibleTrigger>
      <CollapsibleContent role="group" aria-label="Details" className="mt-1 space-y-3 pb-1">
        {requests.map(({ automationId, name, trigger, hasConditions, prompt, project, askedBy }) => (
          <dl key={automationId} className="space-y-1.5">
            <Row label="Automation">
              <AppLink href={appRoute.projectAutomationDetail(project.organizationSlug, project.alias, automationId)} className="underline underline-offset-4">
                {visibleName(name)}
              </AppLink>
            </Row>
            <Row label="Trigger">{TRIGGER_CATALOG[trigger].label}{hasConditions && ", with conditions"}</Row>
            {prompt && <Row label="Prompt"><span className="whitespace-pre-wrap">{visible(prompt)}</span></Row>}
            <Row label="Project">{visibleName(`${project.name} (${project.organizationSlug}/${project.alias})`)}</Row>
            <Row label="Asked by">{visibleName(askedBy)}</Row>
          </dl>
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** What this thread's agent asked for its automations, as one card for the thread's request deck. */
export function useAutomationRequests(threadId: Id<"cliThreads">) {
  const requests = useQuery(api.integrations.automationTools.pending, { threadId });
  if (!requests?.length) return [];
  return [{
    id: "automation-tools",
    isQuestion: false,
    label: titleOf(requests),
    render: (inactive: boolean, several: boolean) => <AutomationRequestCard requests={requests} disabled={inactive} around={String(several)} />,
  }];
}

/** What waits in a whole project, also when nobody asked in a thread. One card for each that asked. */
export function AutomationRequests({ projectId }: { projectId: Id<"projects"> }) {
  const requests = useQuery(api.integrations.automationTools.pending, { projectId });
  // A card that comes, goes or grows moves the ones after it.
  const around = JSON.stringify(requests?.map(({ review }) => review));
  return [...Map.groupBy(requests ?? [], ({ card }) => card)].map(([card, own]) => <AutomationRequestCard key={card} requests={own} around={around} />);
}
