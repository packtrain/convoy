"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Check, ChevronRight, X, Zap } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { AutomationRequest } from "@/convex/integrations/lib/validators";
import { TRIGGER_CATALOG } from "@/convex/lib/contracts/automations";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ConfirmDialog } from "@/components/ui/dialog";
import { showConvexErrorToast } from "@/lib/errors";
import { editsText, visible, visibleName } from "@/lib/integrations/naming";
import { AppLink, appRoute } from "@/lib/navigation";
import { CardBody, Row } from "../approvals/approval-card";
import { SplitButton } from "../approvals/split-button";
import { useSettled } from "../approvals/use-settled";
import { OutsideTextWarning, ToolNames } from "./tool-names";

const titleOf = ({ name }: AutomationRequest) => `Let “${visibleName(name)}” make changes without asking?`;
const deletes = (requests: AutomationRequest[]) => requests.some(({ tools }) => tools.some((tool) => tool.destructive));
const reviews = (requests: AutomationRequest[]) => JSON.stringify(requests.map(({ review }) => review));

/** Each tool once. One that anyone saw as destructive stays that. */
const once = (tools: AutomationRequest["tools"]) =>
  [...new Map([...tools, ...tools.filter((tool) => tool.destructive)].map((tool) => [`${tool.connectionId}:${tool.operation}`, tool])).values()];

/** Each automation once, with everything that anyone asked for it. */
const byAutomation = (requests: AutomationRequest[]) =>
  [...Map.groupBy(requests, ({ automationId }) => automationId).values()].map((own) => ({ ...own[0], tools: once(own.flatMap(({ tools }) => tools)) }));

type CardProps = {
  request: AutomationRequest;
  /** Every one in the same deck, this one too. */
  waiting: AutomationRequest[];
  /** Whose agent asked. */
  whose: string;
  disabled: boolean;
  several: boolean;
};

/** What an agent asked for one of its automations (docs/specs/connectors.md#when-an-agent-asks). */
function AutomationRequestCard({ request, waiting, whose, disabled, several }: CardProps) {
  const decide = useMutation(api.integrations.automationTools.decide);
  const [busy, setBusy] = useState(false);
  // What the open confirmation lists.
  const [listed, setListed] = useState<AutomationRequest[] | null>(null);
  // Any other request or edit: the next click must not answer for what nobody read.
  const settled = useSettled(disabled ? null : JSON.stringify([request.review, reviews(waiting), several]));
  const off = !settled || busy;
  // The confirmation can open under the pointer, so the second click of a double click must not answer it.
  const read = useSettled(listed && "open");
  const automations = byAutomation(waiting).length;
  const destructive = deletes([request]);
  async function answer(requests: AutomationRequest[], allow: boolean) {
    setBusy(true);
    try {
      await decide({ items: requests.map(({ automationId, review }) => ({ automationId, review })), allow });
    } catch (error) {
      showConvexErrorToast(error, "Could not save your decision");
    } finally {
      setBusy(false);
    }
  }
  function allowListed(requests: AutomationRequest[]) {
    if (!off && reviews(requests) === reviews(waiting)) return void answer(requests, true);
    toast.error("Nothing was allowed. What was asked for just changed. Look at it again.");
  }
  return (
    <div className="flex max-h-[45dvh] min-w-0 flex-col overflow-y-auto rounded-lg border border-border bg-card p-3 text-xs">
      <div className="mb-2 shrink-0">
        <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
          <div className="flex min-w-0 gap-2">
            <span className="flex h-5 shrink-0 items-center"><Zap className="size-4" /></span>
            <span className="min-w-0 [overflow-wrap:anywhere]">{titleOf(request)}</span>
          </div>
          {/* Also here, because the tool that can may be out of view. */}
          {destructive && <Badge variant="destructive">Can delete or overwrite</Badge>}
        </div>
        <p className="mt-0.5 text-muted-foreground [overflow-wrap:anywhere]">{whose} agent {request.created ? "set" : "changed"} this{request.created && " up"}</p>
      </div>
      <CardBody label="What it may change">
        <Asked request={request} />
        <Details request={request} />
      </CardBody>
      <div className="mt-1 flex shrink-0 flex-wrap items-center gap-2">
        <SplitButton
          destructive={destructive}
          disabled={off}
          onClick={() => void answer([request], true)}
          more="More ways to allow"
          choices={automations > 1 ? [{ label: `Allow all ${automations}…`, onSelect: () => setListed(waiting) }] : []}
        >
          <Check /> Allow
        </SplitButton>
        <Button size="sm" variant="outline" disabled={off} onClick={() => void answer([request], false)}>
          <X /> Decline
        </Button>
      </div>
      {listed && (
        <ConfirmDialog
          open
          size="lg"
          dialogContentClassName="[&_[data-slot=dialog-title]]:pr-6"
          title={`Allow all ${byAutomation(listed).length} automations to make changes without asking?`}
          // The dialog itself, not the list: that would open with an outline around it.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus();
          }}
          onClose={() => setListed(null)}
          confirm={{ label: "Allow all", disabled: !read, variant: deletes(listed) ? "destructive" : "default", onClick: () => allowListed(listed) }}
        >
          <div className="flex max-h-[55dvh] min-w-0 flex-col text-xs">
            {deletes(listed) && <Badge variant="destructive" className="mb-2">Can delete or overwrite</Badge>}
            <CardBody label="What they may change">
              <div className="space-y-3">
                {byAutomation(listed).map((item) => (
                  <div key={item.automationId} className="space-y-1.5">
                    <p className="text-sm font-medium [overflow-wrap:anywhere]">{visibleName(item.name)}</p>
                    {item.runsAs !== null && <p className="text-muted-foreground [overflow-wrap:anywhere]">Runs as {visibleName(item.runsAs)}</p>}
                    <Asked request={item} />
                  </div>
                ))}
              </div>
            </CardBody>
          </div>
        </ConfirmDialog>
      )}
    </div>
  );
}

/** What an admin has to see before they allow it. */
function Asked({ request: { tools, paused, outsideAuthors } }: { request: AutomationRequest }) {
  return (
    <div className="space-y-1.5 text-sm">
      <ToolNames tools={tools} />
      {paused && <p className="text-warning-foreground [overflow-wrap:anywhere]">{visible(editsText(paused))}. Allow also approves that.</p>}
      {outsideAuthors && <OutsideTextWarning />}
    </div>
  );
}

function Details({ request: { automationId, name, trigger, hasConditions, prompt, project, runsAs } }: { request: AutomationRequest }) {
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex items-center gap-1 rounded py-1 text-muted-foreground hover:text-foreground">
        <ChevronRight className="size-3.5 shrink-0 group-data-[state=open]:rotate-90" />
        Details
      </CollapsibleTrigger>
      <CollapsibleContent role="group" aria-label="Details">
        <dl className="mt-1 space-y-1.5 pb-1">
          <Row label="Automation">
            <AppLink href={appRoute.projectAutomationDetail(project.organizationSlug, project.alias, automationId)} className="underline underline-offset-4">
              {visibleName(name)}
            </AppLink>
          </Row>
          {runsAs !== null && <Row label="Runs as">{visibleName(runsAs)}</Row>}
          <Row label="Trigger">{TRIGGER_CATALOG[trigger].label}{hasConditions && ", with conditions"}</Row>
          {prompt && <Row label="Prompt"><span className="whitespace-pre-wrap">{visible(prompt)}</span></Row>}
          <Row label="Project">{visibleName(`${project.name} (${project.organizationSlug}/${project.alias})`)}</Row>
        </dl>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** What agents asked for their automations, as cards for a deck: in the viewer's thread, or everything that waits in a project. */
export function useAutomationRequests(where: { threadId: Id<"cliThreads"> } | { projectId: Id<"projects"> } | "skip") {
  const waiting = useQuery(api.integrations.automationTools.pending, where) ?? [];
  const own = where !== "skip" && "threadId" in where;
  return waiting.map((request) => ({
    id: `${request.card}:${request.automationId}`,
    isQuestion: false,
    // Only its name: the list of requests cuts off more.
    label: visibleName(request.name),
    render: (inactive: boolean, several: boolean) => (
      <AutomationRequestCard request={request} waiting={waiting} whose={own ? "Your" : `${visibleName(request.askedBy)}’s`} disabled={inactive} several={several} />
    ),
  }));
}
