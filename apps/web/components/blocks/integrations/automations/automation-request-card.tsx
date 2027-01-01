"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { ArrowDown, Check, ChevronRight, X, Zap } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { AutomationRequest } from "@/convex/integrations/lib/validators";
import { TRIGGER_CATALOG } from "@/convex/lib/contracts/automations";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ConfirmDialog } from "@/components/ui/dialog";
import { showConvexErrorToast } from "@/lib/errors";
import { editsText, visible, visibleName } from "@/lib/integrations/naming";
import { AppLink, appRoute } from "@/lib/navigation";
import { CardBody, Row, useMoreBelow } from "../approvals/approval-card";
import { SplitButton } from "../approvals/split-button";
import { useSettled } from "../approvals/use-settled";
import { EventName, outsideWarning, ToolNames, ToolsWarning } from "./tool-names";

const titleOf = ({ name, event }: AutomationRequest) => (event?.asked ? `Turn on “${visibleName(name)}”?` : `Let “${visibleName(name)}” make changes without asking?`);
const deletes = (requests: AutomationRequest[]) => requests.some(({ tools }) => tools.some((tool) => tool.destructive));
const reviews = (requests: AutomationRequest[]) => JSON.stringify(requests.map(({ review }) => review));

/** Each tool once. One that anyone saw as destructive stays that. */
const once = (tools: AutomationRequest["tools"]) =>
  [...new Map([...tools, ...tools.filter((tool) => tool.destructive)].map((tool) => [`${tool.connectionId}:${tool.operation}`, tool])).values()];

/** Each automation once, with everything that anyone asked for it. */
const byAutomation = (requests: AutomationRequest[]) =>
  [...Map.groupBy(requests, ({ automationId }) => automationId).values()].map((own) => ({ ...(own.find(({ event }) => event?.asked) ?? own[0]), tools: once(own.flatMap(({ tools }) => tools)) }));

/** What can delete, then what an edit or someone outside can steer, then the rest. */
const urgency = (request: AutomationRequest) => (deletes([request]) ? 0 : request.paused || request.outsideAuthors ? 1 : 2);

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
        <div className="flex min-w-0 gap-2 text-sm font-medium">
          <span className="flex h-5 shrink-0 items-center"><Zap className="size-4" /></span>
          <span className="min-w-0 [overflow-wrap:anywhere]">{titleOf(request)}</span>
        </div>
        <p className="mt-0.5 text-muted-foreground [overflow-wrap:anywhere]">{whose} agent {request.created ? "set" : "changed"} this{request.created && " up"}</p>
      </div>
      <CardBody label="What it may change">
        <Asked request={request} among={waiting} />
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
          dialogContentClassName="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] pt-3 [&_[data-slot=dialog-footer]]:flex-row [&_[data-slot=dialog-footer]>button]:flex-1 sm:[&_[data-slot=dialog-footer]>button]:flex-none [&_[data-slot=dialog-title]]:pr-7 [&_[data-slot=dialog-title]]:leading-5 [&_[data-slot=dialog-title]]:font-semibold [&_[data-slot=dialog-title]]:text-balance"
          title={listed.some(({ event }) => event?.asked) ? "Allow all of these?" : "Let these automations use the tools below without asking?"}
          // The dialog itself, not the list: that would open with an outline around it.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus();
          }}
          onClose={() => setListed(null)}
          confirm={{ label: `Allow all ${byAutomation(listed).length}`, disabled: !read, variant: deletes(listed) ? "destructive" : "default", onClick: () => allowListed(listed) }}
        >
          <AllAsked requests={listed} />
        </ConfirmDialog>
      )}
    </div>
  );
}

/** Every automation with its tools. It scrolls between the dialog's title and its buttons. */
function AllAsked({ requests }: { requests: AutomationRequest[] }) {
  const { more, ref, measure } = useMoreBelow(24);
  return (
    <div className="relative -mx-4 -mt-1 -mb-4 flex max-h-[65dvh] min-h-0 flex-col border-t">
      <div ref={ref} onScroll={(event) => measure(event.currentTarget)} role="group" aria-label="Automations and tools" className="min-h-0 scroll-pb-10 overflow-y-auto overscroll-contain px-4 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset" tabIndex={0}>
        <ul className="divide-y">
          {byAutomation(requests).toSorted((a, b) => urgency(a) - urgency(b)).map((item) => (
            <li key={item.automationId} className="py-2">
              <h3 className="font-medium [overflow-wrap:anywhere]">{visibleName(item.name)}</h3>
              <div className="mt-0.5"><Asked request={item} among={requests} all /></div>
            </li>
          ))}
        </ul>
      </div>
      {more && (
        <p className="pointer-events-none absolute inset-x-0 bottom-0 flex h-8 items-end justify-center gap-1 bg-linear-to-t from-background from-50% to-transparent pb-0.5 text-xs text-muted-foreground">
          {more === "warnings" ? "More warnings below" : "More below"} <ArrowDown className="mb-px size-3.5" aria-hidden="true" />
        </p>
      )}
    </div>
  );
}

/** What an admin has to see before they allow it. `among` is every request that shows at the same time. */
function Asked({ request: { event, actions, tools, paused, outsideAuthors, runsAs }, among, all = false }: { request: AutomationRequest; among: AutomationRequest[]; all?: boolean }) {
  const startsThread = actions.includes("start_thread");
  const makesTask = actions.includes("create_task");
  const names = <ToolNames tools={tools} among={among.flatMap((request) => request.tools)} />;
  return (
    <div className="space-y-1">
      {/* Above the tools: the risk is what starts the automation, not what it uses. */}
      {outsideAuthors && <ToolsWarning>{outsideWarning(outsideAuthors, startsThread).replace(/^./, (letter) => letter.toUpperCase())}</ToolsWarning>}
      {event?.asked || makesTask ? (
        <dl className="space-y-1.5">
          {event?.asked && <Row label="Starts on"><EventName event={event} /></Row>}
          {makesTask && <Row label="Does">{startsThread ? "Creates a task and starts a thread on it" : "Creates a task"}</Row>}
          {tools.length > 0 && <Row label="Without asking">{names}</Row>}
        </dl>
      ) : (
        names
      )}
      {all && runsAs !== null && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">Runs as <span className="font-medium">{visibleName(runsAs)}</span></p>}
      {paused && <ToolsWarning>{visible(editsText(paused))}. Allow{all && " all"} approves {paused.length > 1 ? "those edits" : "that edit"} too.</ToolsWarning>}
    </div>
  );
}

function Details({ request: { automationId, name, trigger, event, hasConditions, prompt, project, runsAs } }: { request: AutomationRequest }) {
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
          <Row label="Trigger">{event ? visible(`${event.name} in ${event.connection}`) : TRIGGER_CATALOG[trigger].label}{hasConditions && ", with conditions"}</Row>
          {prompt && <Row label="Prompt"><span className="whitespace-pre-wrap">{visible(prompt)}</span></Row>}
          <Row label="Workspace">{visibleName(`${project.name} (${project.organizationSlug}/${project.alias})`)}</Row>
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
