"use client";

import { useCallback, useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { useMutation } from "convex/react";
import { Check, CircleAlert, ShieldQuestion, X } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { ApprovalCard as Approval } from "@/convex/integrations/lib/validators";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { showConvexErrorToast } from "@/lib/errors";
import { cn } from "@/lib/utils";

// Everything one approval is bound to, for the person who decides (docs/specs/connectors.md#approvals).

/** Characters that don't show, look like a space or reorder the text around them, and the ⟨ that marks them here. An emoji keeps its color selector. */
const hidden = /(?!(?<=\p{Extended_Pictographic})\uFE0F|[ \n])[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800\u27E8]/gu;
const spaces = (gap: string) => (gap.length === 1 ? "⟨1 space⟩" : `⟨${gap.length} spaces⟩`);
/** Text as it is sent, with nothing in it that a person can't see. */
function visible(text: string) {
  return text
    .replace(hidden, (char) => `⟨U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`)
    // Every gap once, then a look at what follows: `/ +$/` takes seconds for a long one.
    .replace(/ +/g, (gap, at: number, all: string) => ("\n".includes(all.charAt(at + gap.length)) ? spaces(gap) : gap))
    .replace(/\n{4,}/g, (gap) => `⟨${gap.length - 1} empty lines⟩`)
    .replace(/\n$/, "\n⟨empty line⟩");
}

/** A name on one line. A browser draws several spaces as one, and two accounts can differ only in that. */
export function visibleName(name: string) {
  return visible(name).replace(/ {2,}/g, spaces).replaceAll("\n", "⟨new line⟩");
}

/** Tells text from the number, list or yes/no it reads like. */
function textMark(value: unknown) {
  if (typeof value !== "string") return null;
  if (value.trim() === "") return "Empty";
  try {
    JSON.parse(value);
    return "Text";
  } catch {
    return null;
  }
}

/** Whether a box has more below what shows. The scrollbar alone doesn't say so everywhere. */
function useMoreBelow() {
  const [more, setMore] = useState(false);
  const measure = (box: HTMLElement) => setMore(box.scrollHeight - box.scrollTop - box.clientHeight > 4);
  const ref = useCallback((box: HTMLElement | null) => {
    if (!box || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure(box));
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  return { more, ref, measure };
}

/** False for a moment after `key` changes, so a double click on one request doesn't land on the next one. Null is never settled. */
function useSettled(key: string | null) {
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    if (key === null) return;
    const timer = setTimeout(() => setSettled(key), 1000);
    return () => {
      clearTimeout(timer);
      setSettled(null);
    };
  }, [key]);
  return key !== null && settled === key;
}

/** Whether a deadline passed, also when the computer slept through it. `then` runs when it passes while this is on screen. */
export function usePassed(at: number, then?: () => void) {
  const [before] = useState(() => at <= Date.now());
  const [passed, setPassed] = useState(before);
  const during = passed && !before;
  useEffect(() => {
    const check = () => setPassed(at <= Date.now());
    // The longest a browser's timer can wait.
    const timer = setTimeout(check, Math.min(Math.max(at - Date.now(), 0), 2 ** 31 - 1));
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [at]);
  const pass = useEffectEvent(() => then?.());
  useEffect(() => {
    if (during) pass();
  }, [during]);
  return { passed, during };
}

type Entry = Approval["history"]["entries"][number];

const happened: Record<Entry["outcome"], string> = {
  success: "it went through",
  uncertain: "it was sent, and Convoy doesn’t know if it went through",
  provider: "it failed, and part of it may have happened",
  declined: "it was declined",
};

/** What already happened to the same change. The person accepts it here, so nobody approves past a warning they didn't see. */
function History({ entries, service, checked, disabled, check }: { entries: Entry[]; service: string; checked: boolean; disabled: boolean; check: (checked: boolean) => void }) {
  const ran = entries.some((entry) => entry.outcome !== "declined");
  return (
    <div className="mb-2 flex shrink-0 items-start gap-2 rounded-md border border-warning/40 bg-warning-soft p-2 text-warning-foreground">
      <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
      <div className="min-w-0 space-y-1.5">
        <div role="alert">
          <p className="font-medium">The same change was asked for before</p>
          <ul>
            {entries.map(({ at, outcome }, index) => (
              <li key={index}>
                {new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}: {happened[outcome]}
              </li>
            ))}
          </ul>
          {ran && <p>Check in {service} first, or it may happen twice.</p>}
        </div>
        <label className="flex w-fit items-center gap-2 py-1 font-medium">
          <Checkbox checked={checked} disabled={disabled} onCheckedChange={(next) => check(next === true)} className="border-current" />
          {ran ? "Make this change again" : "Make this change anyway"}
        </label>
      </div>
    </div>
  );
}

/** A field's name, and what Convoy says about it in a box of its own: a name can contain any text. */
function FieldName({ name, note }: { name: string; note?: string | null }) {
  return (
    <p className="whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
      <span>{visible(name)}</span>
      {note && <Badge variant="outline" className="ml-1.5 align-middle">{note}</Badge>}
    </p>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-3 sm:grid-cols-[7rem_minmax(0,1fr)]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

export function ApprovalCard({ approval, disabled = false, className, decided }: { approval: Approval; disabled?: boolean; className?: string; decided?: () => void }) {
  const { approvalId, names, identity, signIn, tool, operation, history } = approval;
  const decide = useMutation(api.integrations.approvals.decide);
  const [busy, setBusy] = useState(false);
  // The history that the person accepted. Another one starts unticked.
  const [accepted, setAccepted] = useState<string | null>(null);
  const known = history.entries.length === 0 || accepted === history.revision;
  const { more, ref, measure } = useMoreBelow();
  const { passed: over } = usePassed(approval.expiresAt, decided);
  const locked = !useSettled(disabled ? null : approvalId) || busy || over;
  const input = Object.entries(JSON.parse(approval.input) as Record<string, unknown>);
  const defaults = tool.unset.filter((field) => field.default !== null);
  const empty = tool.unset.filter((field) => field.default === null);
  async function answer(approve: boolean) {
    if (locked || (approve && !known)) return;
    setBusy(true);
    try {
      await decide({ approvalId, approve, ...(approve ? { revision: history.revision } : {}) });
    } catch (error) {
      showConvexErrorToast(error, "Could not save your decision");
      setBusy(false);
    }
    // Also after a refusal: what the card shows may be out of date.
    decided?.();
  }
  return (
    <div className={cn("flex min-w-0 flex-col overflow-y-auto rounded-lg border border-border bg-card p-3 text-xs", className)}>
      <div className="mb-2 flex shrink-0 flex-wrap items-center gap-2 text-sm font-medium">
        <ShieldQuestion className="size-4 shrink-0" />
        <span className="min-w-0 [overflow-wrap:anywhere]">Allow this change in {names.service}?</span>
        {tool.destructive && <Badge variant="destructive">Can delete or overwrite</Badge>}
      </div>
      {history.entries.length > 0 && (
        <History entries={history.entries} service={names.service} checked={known} disabled={locked} check={(checked) => setAccepted(checked ? history.revision : null)} />
      )}
      {/* It scrolls on its own, so the buttons stay in reach. On a screen too short for both, the whole card scrolls too. */}
      <div ref={ref} onScroll={(event) => measure(event.currentTarget)} role="group" aria-label="The change" className="min-h-32 overflow-y-auto" tabIndex={0}>
        <dl className="space-y-1">
          <Row label="Action">
            <span className="font-medium">{visible(tool.name)}</span> <span className="font-mono text-[11px] text-muted-foreground">{operation}</span>
            {tool.description && <span className="block text-muted-foreground">{visible(tool.description)}</span>}
          </Row>
          <Row label="Connection">{visibleName(names.connection)}</Row>
          <Row label="Account">
            {identity !== null ? visibleName(identity) : signIn ? `Convoy can’t see whose ${names.service} account this is` : `None, ${names.service} needs no sign-in`}
            {signIn && <span className="text-muted-foreground"> · {visibleName(names.resource)}</span>}
          </Row>
          <Row label="Sent through">Composio · {visibleName(names.gateway)}</Row>
          <Row label="Project">{visibleName(names.project)}</Row>
        </dl>
        <div role="group" aria-label="What is sent" className="mt-2 divide-y rounded-md border bg-muted/30">
          {input.length === 0 && <p className="p-2 text-muted-foreground">{defaults.length === 0 ? "Nothing besides the action itself." : "The agent set nothing. The service uses these:"}</p>}
          {input.map(([name, value]) => (
            <div key={name} className="p-2">
              <FieldName name={name} note={textMark(value)} />
              <pre className="font-mono whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
                {visible(typeof value === "string" ? value : JSON.stringify(value, null, 2))}
              </pre>
            </div>
          ))}
          {defaults.map((field) => (
            <div key={field.name} className="p-2">
              <FieldName name={field.name} note="Default, not set by the agent" />
              <pre className="font-mono whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">{visible(field.default!)}</pre>
            </div>
          ))}
          {empty.length > 0 && (
            <p className="flex flex-wrap items-center gap-1 p-2 whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
              Not set: {empty.map((field) => <span key={field.name} className="min-w-0 rounded border px-1">{visible(field.name)}</span>)}
            </p>
          )}
        </div>
      </div>
      {more && <p className="mt-1 shrink-0 text-muted-foreground">There is more below. Scroll to read all of it.</p>}
      <div className="mt-3 flex shrink-0 flex-wrap items-center gap-2">
        <Button size="sm" variant={tool.destructive ? "destructive" : "default"} disabled={locked || !known} onClick={() => void answer(true)}>
          <Check /> Approve once
        </Button>
        <Button size="sm" variant="outline" disabled={locked} onClick={() => void answer(false)}>
          <X /> Decline
        </Button>
        <span className="text-muted-foreground">{over ? "The time to decide is over." : "Runs once, within an hour, exactly as shown."}</span>
      </div>
    </div>
  );
}
